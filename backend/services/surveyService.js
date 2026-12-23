/**
 * Dịch vụ nghiệp vụ Khảo sát & Đánh giá Chất lượng (TUAF Survey Service)
 * - Trả về danh sách phiếu đúng đối tượng & đúng hệ đào tạo (ĐH vs SĐH, GV vs CBVC)
 * - Nộp phiếu theo kiến trúc Ẩn danh 2 lớp trong 1 transaction nguyên tử
 * - Hỗ trợ chế tài real-time: mở khóa xem điểm học phần, chặn Một cửa, khóa mềm Thanh toán giờ giảng
 * - Báo cáo tiến độ hoàn thành theo lớp (GVCN) và theo Khoa (BCN Khoa)
 */
const { Op } = require('sequelize');
const { sequelize } = require('../config/db');
const SurveyTemplate = require('../models/SurveyTemplate');
const SurveyQuestion = require('../models/SurveyQuestion');
const SurveyCampaign = require('../models/SurveyCampaign');
const SurveyTarget = require('../models/SurveyTarget');
const SurveyParticipation = require('../models/SurveyParticipation');
const SurveyResponse = require('../models/SurveyResponse');
const { sql } = require('./namvietConnector');
const tuafQueries = require('./tuafQueries');
const {
  isUserEligibleForCampaign,
  evaluateResponseQuality,
  buildAnonymousResponsePayload
} = require('../utils/surveyRules');
const {
  resolveUserSurveyProfile,
  fetchSupportUnitsFromTuaf
} = require('./surveySyncService');

/**
 * Đọc danh sách học phần SV đã học trong 1 học kỳ / năm học (SQL Server TUAF — chỉ đọc)
 * Dùng để sinh tự động danh sách mục tiêu khảo sát học phần cho SV (đã trừ môn miễn khảo sát)
 */
async function fetchStudentCoursesForSurvey(pool, idSv, hocKy, namHoc) {
  if (!pool || !idSv) return [];

  const req = pool.request().input('idSv', sql.UniqueIdentifier, idSv);
  let termFilter = '';
  if (hocKy && namHoc) {
    req.input('hocKy', sql.Int, Number(hocKy));
    req.input('namHoc', sql.NVarChar(50), String(namHoc));
    termFilter = 'AND d.Hoc_ky = @hocKy AND d.Nam_hoc = @namHoc';
  }

  const res = await req.query(`
    SELECT DISTINCT
      d.ID_mon,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName,
      ISNULL(NULLIF(mh.So_hoc_trinh_mh, 0), mh.So_hoc_trinh) AS credits,
      d.Hoc_ky AS semester,
      d.Nam_hoc AS schoolYear
    FROM MARK_Diem_TC d
    JOIN dmMonHoc mh ON d.ID_mon = mh.ID_mon
    WHERE d.ID_sv = @idSv
      ${termFilter}
    ORDER BY d.Nam_hoc DESC, d.Hoc_ky DESC, mh.Ten_mon ASC
  `);

  const exemptIds = await tuafQueries.getExemptCourseIds(pool).catch(() => new Set());
  return (res.recordset || [])
    .filter((r) => !exemptIds.has(String(r.ID_mon)))
    .map((r) => ({
      targetKey: `mon_${r.ID_mon}`,
      targetType: 'course_section',
      targetName: String(r.courseName || '').trim(),
      targetSubTitle: `${String(r.courseCode || '').trim()} • ${Number(r.credits) || 0} TC • HK${r.semester} ${r.schoolYear}`,
      tuafMonId: String(r.ID_mon),
      metaJson: {
        idMon: String(r.ID_mon),
        courseCode: String(r.courseCode || '').trim(),
        courseName: String(r.courseName || '').trim(),
        credits: Number(r.credits) || 0,
        semester: r.semester,
        schoolYear: r.schoolYear
      }
    }));
}

/**
 * Lấy danh sách ID_mon mà SV đã khảo sát trên App (dùng hợp nhất mở khóa điểm trên GradesScreen)
 */
async function getAppSurveyedMonIdsForUser(userId, schoolYear = null) {
  if (!userId) return new Set();
  const where = {
    userId,
    tuafMonId: { [Op.ne]: null }
  };
  const include = [];
  if (schoolYear) {
    include.push({
      model: SurveyCampaign,
      as: 'campaign',
      attributes: ['id', 'schoolYear'],
      where: {
        [Op.or]: [{ schoolYear: String(schoolYear) }, { schoolYear: null }]
      },
      required: false
    });
  }
  const rows = await SurveyParticipation.findAll({ where, include, attributes: ['tuafMonId'] });
  return new Set(rows.map((r) => String(r.tuafMonId)).filter(Boolean));
}

/**
 * Lấy toàn bộ đợt khảo sát & danh sách phiếu cần làm cho người dùng đang đăng nhập
 * (lọc chặt ĐÚNG đối tượng & ĐÚNG hệ đào tạo ĐH vs SĐH)
 */
async function getPendingSurveysForUser(user, pool, { now = new Date() } = {}) {
  const profile = await resolveUserSurveyProfile(pool, user);

  const campaigns = await SurveyCampaign.findAll({
    where: {
      status: 'active',
      startAt: { [Op.lte]: now },
      endAt: { [Op.gte]: now }
    },
    include: [
      { model: SurveyTemplate, as: 'template', attributes: ['id', 'code', 'title', 'description', 'sourceType'] },
      { model: SurveyTarget, as: 'targets' }
    ],
    order: [['endAt', 'ASC']]
  });

  const eligibleCampaigns = campaigns.filter((c) => isUserEligibleForCampaign(profile, c.toJSON ? c.toJSON() : c, now));
  if (eligibleCampaigns.length === 0) {
    return {
      profile,
      campaigns: [],
      totalPendingCount: 0,
      totalCompletedCount: 0,
      enforcement: {
        lockCourseGrade: false,
        lockOneStop: false,
        lockTeachingPayment: false,
        blockingCampaigns: []
      }
    };
  }

  const campaignIds = eligibleCampaigns.map((c) => c.id);
  const participations = await SurveyParticipation.findAll({
    where: {
      userId: user.id,
      campaignId: { [Op.in]: campaignIds }
    }
  });
  const doneSetByCampaign = new Map();
  for (const p of participations) {
    if (!doneSetByCampaign.has(p.campaignId)) doneSetByCampaign.set(p.campaignId, new Set());
    doneSetByCampaign.get(p.campaignId).add(String(p.targetKey));
    if (p.tuafMonId) doneSetByCampaign.get(p.campaignId).add(`mon_${p.tuafMonId}`);
  }

  const enriched = [];
  let totalPendingCount = 0;
  let totalCompletedCount = 0;
  let lockCourseGrade = false;
  let lockOneStop = false;
  let lockTeachingPayment = false;
  const blockingCampaigns = [];

  for (const camp of eligibleCampaigns) {
    const doneSet = doneSetByCampaign.get(camp.id) || new Set();
    let targets = [];

    if (camp.scopeType === 'course_evaluation' && user.role === 'student') {
      targets = await fetchStudentCoursesForSurvey(pool, user.tuafStudentId, camp.semester, camp.schoolYear);
      // Cộng gộp trạng thái đã khảo sát trên Cổng Web Trường (QLDG_KetQua_MonSinhVien)
      let webSurveyed = new Set();
      if (pool && user.tuafStudentId && camp.schoolYear) {
        webSurveyed = await tuafQueries.getStudentSurveyedCourses(pool, user.tuafStudentId, camp.schoolYear).catch(() => new Set());
      }
      targets = targets.map((t) => ({
        ...t,
        completed: doneSet.has(t.targetKey) || (t.tuafMonId && webSurveyed.has(String(t.tuafMonId))),
        completedSource: doneSet.has(t.targetKey) ? 'app' : (t.tuafMonId && webSurveyed.has(String(t.tuafMonId)) ? 'tuaf_web' : null)
      }));
    } else if (camp.scopeType === 'support_unit') {
      let baseTargets = (camp.targets || []).map((t) => ({
        targetKey: t.targetKey,
        targetType: t.targetType,
        targetName: t.targetName,
        targetSubTitle: t.targetSubTitle || '',
        tuafMonId: null,
        metaJson: t.metaJson || null
      }));
      if (baseTargets.length === 0 && pool) {
        const units = await fetchSupportUnitsFromTuaf(pool, { onlySupportDepartments: true }).catch(() => []);
        baseTargets = units.slice(0, 12).map((u) => ({
          targetKey: `dept_${u.idDv}`,
          targetType: 'support_unit',
          targetName: u.name,
          targetSubTitle: u.code ? `Mã đơn vị: ${u.code}` : 'Đơn vị phục vụ',
          tuafMonId: null,
          metaJson: { idDv: u.idDv, code: u.code, name: u.name }
        }));
      }
      targets = baseTargets.map((t) => ({
        ...t,
        completed: doneSet.has(t.targetKey),
        completedSource: doneSet.has(t.targetKey) ? 'app' : null
      }));
    } else {
      const configured = (camp.targets || []);
      if (configured.length > 0) {
        targets = configured.map((t) => ({
          targetKey: t.targetKey,
          targetType: t.targetType,
          targetName: t.targetName,
          targetSubTitle: t.targetSubTitle || '',
          tuafMonId: null,
          metaJson: t.metaJson || null,
          completed: doneSet.has(t.targetKey),
          completedSource: doneSet.has(t.targetKey) ? 'app' : null
        }));
      } else {
        targets = [
          {
            targetKey: 'general',
            targetType: 'general',
            targetName: camp.title,
            targetSubTitle: camp.template?.title || 'Phiếu khảo sát',
            tuafMonId: null,
            metaJson: null,
            completed: doneSet.has('general'),
            completedSource: doneSet.has('general') ? 'app' : null
          }
        ];
      }
    }

    const completedCount = targets.filter((t) => t.completed).length;
    const pendingCount = targets.length - completedCount;
    totalCompletedCount += completedCount;
    totalPendingCount += pendingCount;

    if (pendingCount > 0) {
      if (camp.enforcementMode === 'lock_course_grade') lockCourseGrade = true;
      if (camp.enforcementMode === 'lock_onestop') {
        lockOneStop = true;
        blockingCampaigns.push({ id: camp.id, title: camp.title, pendingCount, enforcementMode: camp.enforcementMode });
      }
      if (camp.enforcementMode === 'lock_teaching_payment') {
        lockTeachingPayment = true;
        blockingCampaigns.push({ id: camp.id, title: camp.title, pendingCount, enforcementMode: camp.enforcementMode });
      }
    }

    enriched.push({
      id: camp.id,
      code: camp.code,
      title: camp.title,
      description: camp.description || camp.template?.description || '',
      templateId: camp.templateId,
      audienceType: camp.audienceType,
      educationLevelScope: camp.educationLevelScope,
      scopeType: camp.scopeType,
      semester: camp.semester,
      schoolYear: camp.schoolYear,
      startAt: camp.startAt,
      endAt: camp.endAt,
      enforcementMode: camp.enforcementMode,
      totalTargets: targets.length,
      completedCount,
      pendingCount,
      targets
    });
  }

  return {
    profile,
    campaigns: enriched,
    totalPendingCount,
    totalCompletedCount,
    enforcement: {
      lockCourseGrade,
      lockOneStop,
      lockTeachingPayment,
      blockingCampaigns
    }
  };
}

/**
 * Nộp phiếu khảo sát theo kiến trúc ẨN DANH 2 LỚP trong 1 transaction nguyên tử:
 * - Bảng 1 (SurveyParticipations): ghi nhận danh tính đã làm -> mở khóa điểm/tiện ích ngay
 * - Bảng 2 (SurveyResponses): ghi nhận điểm & góp ý TUYỆT ĐỐI KHÔNG chứa userId/username
 */
async function submitSurveyResponse({
  user,
  campaignId,
  targetKey = 'general',
  targetType = 'general',
  targetName = '',
  targetMeta = null,
  tuafMonId = null,
  answers = [],
  openFeedback = '',
  durationSeconds = null,
  pool = null,
  deps = {}
}) {
  const CampaignModel = deps.SurveyCampaign || SurveyCampaign;
  const QuestionModel = deps.SurveyQuestion || SurveyQuestion;
  const ParticipationModel = deps.SurveyParticipation || SurveyParticipation;
  const ResponseModel = deps.SurveyResponse || SurveyResponse;
  const runTx = deps.transaction || ((fn) => sequelize.transaction(fn));
  const getProfile = deps.resolveProfile || ((u) => resolveUserSurveyProfile(pool, u));

  const campaign = await CampaignModel.findByPk(campaignId);
  if (!campaign) {
    const err = new Error('Không tìm thấy đợt khảo sát.');
    err.status = 404;
    throw err;
  }

  const profile = await getProfile(user);
  if (!isUserEligibleForCampaign(profile, campaign.toJSON ? campaign.toJSON() : campaign)) {
    const err = new Error('Tài khoản hoặc hệ đào tạo của bạn không thuộc đối tượng của đợt khảo sát này.');
    err.status = 403;
    throw err;
  }

  const cleanTargetKey = String(targetKey || 'general').trim().slice(0, 120);
  const existing = await ParticipationModel.findOne({
    where: { campaignId: campaign.id, userId: user.id, targetKey: cleanTargetKey }
  });
  if (existing) {
    const err = new Error('Bạn đã hoàn thành phiếu khảo sát này trước đó.');
    err.status = 409;
    throw err;
  }

  const questions = await QuestionModel.findAll({
    where: { templateId: campaign.templateId },
    order: [['sortOrder', 'ASC']]
  });

  const quality = evaluateResponseQuality({
    answers,
    questions: questions.map((q) => (q.toJSON ? q.toJSON() : q)),
    durationSeconds
  });

  if (quality.missingRequiredCodes.length > 0) {
    const err = new Error(`Vui lòng trả lời đầy đủ các câu hỏi bắt buộc (${quality.missingRequiredCodes.slice(0, 5).join(', ')}).`);
    err.status = 400;
    throw err;
  }

  // Suy ra tuafMonId nếu targetKey có dạng mon_<ID_mon>
  const resolvedMonId =
    tuafMonId ||
    (cleanTargetKey.startsWith('mon_') ? cleanTargetKey.slice(4) : null) ||
    (targetMeta && targetMeta.idMon ? String(targetMeta.idMon) : null);

  const respondentGroup =
    user.role === 'student'
      ? profile.educationLevel || 'undergraduate'
      : profile.isGiangVien === false
      ? 'staff'
      : 'lecturer';

  const anonymousPayload = buildAnonymousResponsePayload({
    campaignId: campaign.id,
    templateId: campaign.templateId,
    targetKey: cleanTargetKey,
    targetType: targetType || (campaign.scopeType === 'course_evaluation' ? 'course_section' : campaign.scopeType),
    targetName: targetName || campaign.title,
    targetMeta,
    respondentGroup,
    answersJson: quality.normalizedAnswers,
    avgScore: quality.avgScore,
    openFeedback,
    durationSeconds,
    qualityFlag: quality.qualityFlag
  });

  const result = await runTx(async (t) => {
    const participation = await ParticipationModel.create(
      {
        campaignId: campaign.id,
        userId: user.id,
        username: user.username,
        userRole: user.role,
        studentClass: profile.studentClass || null,
        facultyName: profile.facultyName || null,
        educationLevel: respondentGroup,
        heId: profile.heId || null,
        targetKey: cleanTargetKey,
        targetName: (targetName || campaign.title).slice(0, 300),
        tuafMonId: resolvedMonId ? String(resolvedMonId) : null,
        source: 'app',
        completedAt: new Date()
      },
      { transaction: t }
    );

    const responseRow = await ResponseModel.create(anonymousPayload, { transaction: t });
    return { participation, responseRow };
  });

  return {
    participationId: result.participation.id,
    campaignId: campaign.id,
    targetKey: cleanTargetKey,
    tuafMonId: resolvedMonId,
    avgScore: quality.avgScore,
    unlocked: true
  };
}

/**
 * Kiểm tra xem người dùng có đang bị chặn bởi chế tài khảo sát (`lock_onestop` hoặc `lock_teaching_payment`) không
 */
async function checkUserEnforcementGate(user, gateMode, pool) {
  try {
    const pending = await getPendingSurveysForUser(user, pool);
    const blockers = (pending.enforcement.blockingCampaigns || []).filter((b) => b.enforcementMode === gateMode);
    if (blockers.length > 0) {
      return {
        blocked: true,
        gateMode,
        blockers,
        message:
          gateMode === 'lock_onestop'
            ? `Vui lòng hoàn thành đợt khảo sát "${blockers[0].title}" trước khi gửi hồ sơ Một cửa.`
            : `Vui lòng hoàn thành đợt khảo sát "${blockers[0].title}" (~2 phút) để xem bảng Thanh toán giờ giảng.`
      };
    }
    return { blocked: false, gateMode, blockers: [] };
  } catch (e) {
    console.warn(`⚠️ [SurveyGate:${gateMode}] Fail-open:`, e.message);
    return { blocked: false, gateMode, blockers: [] };
  }
}

/**
 * Báo cáo tiến độ hoàn thành khảo sát theo lớp chủ nhiệm (cho GVCN) — KHÔNG chứa nội dung trả lời
 */
async function getHomeroomSurveyProgress(pool, idLop, campaignId = null) {
  const classPayload = await tuafQueries.getHomeroomStudentsBasic(pool, idLop);
  const students = Array.isArray(classPayload) ? classPayload : (classPayload?.students || []);
  const activeStudents = students.filter((s) => Number(s.statusId) === 0);

  let campaign = null;
  if (campaignId) {
    campaign = await SurveyCampaign.findByPk(campaignId);
  } else {
    campaign = await SurveyCampaign.findOne({
      where: { status: 'active', audienceType: { [Op.in]: ['student', 'postgraduate', 'all'] } },
      order: [['createdAt', 'DESC']]
    });
  }

  if (!campaign) {
    return {
      campaign: null,
      className: classPayload?.className || '',
      summary: { totalStudents: activeStudents.length, participatedStudents: 0, notParticipatedStudents: activeStudents.length, completionRate: 0 },
      students: []
    };
  }

  const codes = activeStudents.map((s) => String(s.studentCode || '').trim()).filter(Boolean);
  const parts = await SurveyParticipation.findAll({
    where: {
      campaignId: campaign.id,
      username: { [Op.in]: codes }
    },
    attributes: ['username', 'targetKey', 'completedAt']
  });

  const countByCode = new Map();
  for (const p of parts) {
    const key = String(p.username).toUpperCase();
    countByCode.set(key, (countByCode.get(key) || 0) + 1);
  }

  const list = activeStudents.map((s) => {
    const code = String(s.studentCode || '').trim();
    const completedSurveys = countByCode.get(code.toUpperCase()) || 0;
    return {
      studentCode: code,
      studentName: s.studentName,
      completedSurveys,
      hasParticipated: completedSurveys > 0
    };
  });

  const participatedStudents = list.filter((x) => x.hasParticipated).length;
  const totalStudents = list.length;
  list.sort((a, b) => Number(a.hasParticipated) - Number(b.hasParticipated) || a.studentName.localeCompare(b.studentName));

  return {
    campaign: { id: campaign.id, title: campaign.title, endAt: campaign.endAt, scopeType: campaign.scopeType },
    className: classPayload?.className || '',
    summary: {
      totalStudents,
      participatedStudents,
      notParticipatedStudents: totalStudents - participatedStudents,
      completionRate: totalStudents > 0 ? Math.round((participatedStudents / totalStudents) * 100) : 0
    },
    students: list
  };
}

/**
 * Báo cáo tỷ lệ tham gia theo Khoa / Đơn vị (cho Ban Chủ nhiệm Khoa & Admin) — KHÔNG chứa nội dung trả lời
 */
async function getFacultySurveyProgress(facultyName = null, campaignId = null) {
  let campaign = null;
  if (campaignId) {
    campaign = await SurveyCampaign.findByPk(campaignId);
  } else {
    campaign = await SurveyCampaign.findOne({
      where: { status: 'active' },
      order: [['createdAt', 'DESC']]
    });
  }

  if (!campaign) return { campaign: null, byFaculty: [], totalParticipations: 0, uniqueParticipants: 0 };

  const where = { campaignId: campaign.id };
  if (facultyName) {
    where.facultyName = { [Op.iLike]: `%${facultyName}%` };
  }

  const rows = await SurveyParticipation.findAll({
    where,
    attributes: ['facultyName', 'studentClass', 'userId', 'userRole']
  });

  const facMap = new Map();
  const globalUsers = new Set();
  for (const r of rows) {
    const fac = r.facultyName || 'Chưa phân đơn vị';
    if (!facMap.has(fac)) facMap.set(fac, { facultyName: fac, totalSubmissions: 0, users: new Set() });
    const entry = facMap.get(fac);
    entry.totalSubmissions += 1;
    entry.users.add(r.userId);
    globalUsers.add(r.userId);
  }

  const byFaculty = Array.from(facMap.values())
    .map((f) => ({
      facultyName: f.facultyName,
      uniqueParticipants: f.users.size,
      totalSubmissions: f.totalSubmissions
    }))
    .sort((a, b) => b.uniqueParticipants - a.uniqueParticipants);

  return {
    campaign: { id: campaign.id, title: campaign.title, audienceType: campaign.audienceType, endAt: campaign.endAt },
    totalParticipations: rows.length,
    uniqueParticipants: globalUsers.size,
    byFaculty
  };
}

module.exports = {
  fetchStudentCoursesForSurvey,
  getAppSurveyedMonIdsForUser,
  getPendingSurveysForUser,
  submitSurveyResponse,
  checkUserEnforcementGate,
  getHomeroomSurveyProgress,
  getFacultySurveyProgress
};
