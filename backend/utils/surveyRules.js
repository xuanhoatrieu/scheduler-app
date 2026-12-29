/**
 * Bộ quy tắc thuần (Pure Rules) cho hệ thống Khảo sát & Đánh giá Chất lượng TUAF:
 * - Phân loại chính xác hệ đào tạo (Đại học vs Sau đại học / Thạc sĩ / Tiến sĩ) từ dmHe
 * - Ánh xạ 9 mẫu phiếu chuẩn QLDG_LoaiDanhGia của Trường
 * - Kiểm tra điều kiện đối tượng tham gia đúng Hệ đào tạo + Vai trò + Khóa
 * - Đánh giá chất lượng phiếu (chống tích bừa / straightlining) & ẩn danh tuyệt đối
 * - Chuẩn hóa bộ câu hỏi import từ JSON / CSV
 */

const POSTGRADUATE_HE_IDS = new Set([3, 5, 11]); // Thạc sĩ (3), Tiến sĩ (5), CTTT SĐH (11)
const UNDERGRADUATE_HE_IDS = new Set([1, 4, 6, 8, 12, 13, 14]); // VLVH, DHCQ, DTTX, CTTT ĐH, CTTT ĐTTX, VB2, dttx1

const DEFAULT_LIKERT_5_OPTIONS = [
  { value: '1', label: 'Hoàn toàn không đồng ý', score: 1 },
  { value: '2', label: 'Không đồng ý', score: 2 },
  { value: '3', label: 'Phân vân / Trung lập', score: 3 },
  { value: '4', label: 'Đồng ý', score: 4 },
  { value: '5', label: 'Hoàn toàn đồng ý', score: 5 }
];

const DEFAULT_SATISFACTION_5_OPTIONS = [
  { value: '1', label: 'Rất không hài lòng', score: 1 },
  { value: '2', label: 'Không hài lòng', score: 2 },
  { value: '3', label: 'Bình thường', score: 3 },
  { value: '4', label: 'Hài lòng', score: 4 },
  { value: '5', label: 'Rất hài lòng', score: 5 }
];

function normalizeText(str) {
  return String(str || '').trim().toLowerCase();
}

/**
 * Phân loại Hệ đào tạo của người học từ bản ghi dmHe (SQL Server TUAF)
 * -> 'postgraduate' (Sau đại học: Thạc sĩ, Tiến sĩ, CTTT SĐH)
 * -> 'undergraduate' (Đại học: Chính quy, VLVH, Từ xa, CTTT ĐH, VB2, ...)
 */
function classifyEducationLevel(heMeta = {}) {
  if (!heMeta || typeof heMeta !== 'object') return 'undergraduate';
  const idHe = Number(heMeta.heId ?? heMeta.ID_he ?? 0);
  if (heMeta.isDoi_tuong_SDH === true || heMeta.isPostgraduate === true || heMeta.NghienCuuSinh === true) {
    return 'postgraduate';
  }
  if (POSTGRADUATE_HE_IDS.has(idHe)) return 'postgraduate';
  if (UNDERGRADUATE_HE_IDS.has(idHe)) return 'undergraduate';

  const code = normalizeText(heMeta.heCode || heMeta.Ma_he);
  const name = normalizeText(heMeta.heName || heMeta.Ten_he);
  if (
    code.includes('thacsi') ||
    code.includes('tiensi') ||
    code.includes('sdh') ||
    code.includes('sđh') ||
    name.includes('thạc sĩ') ||
    name.includes('tiến sĩ') ||
    name.includes('sau đại học') ||
    name.includes('cao học') ||
    name.includes('nghiên cứu sinh') ||
    name.includes('(sđh)')
  ) {
    return 'postgraduate';
  }
  return 'undergraduate';
}

/**
 * Ánh xạ loại phiếu trong bảng QLDG_LoaiDanhGia của Trường sang cấu trúc chuẩn của App
 */
function mapQldgLoaiToMetadata(loaiRow = {}) {
  const id = Number(loaiRow.ID || 0);
  const name = normalizeText(loaiRow.Loai_danh_gia);

  // Phiếu riêng cho Học viên Cao học / Sau đại học (ID=21)
  if (id === 21 || name.includes('cao học') || name.includes('sau đại học') || name.includes('thạc sĩ') || name.includes('tiến sĩ')) {
    return {
      audienceType: 'postgraduate',
      educationLevelScope: 'postgraduate',
      scopeType: loaiRow.IsKhaoSatMonHoc ? 'course_evaluation' : 'general',
      allowedHeIds: [3, 5, 11]
    };
  }

  // Phiếu SV tình nguyện (ID=18) -> sinh viên trong trường (isNgoaiTruong = false)
  if (id === 18) {
    return {
      audienceType: 'student',
      educationLevelScope: 'undergraduate',
      scopeType: 'general',
      allowedHeIds: null
    };
  }

  // Phiếu ngoài trường (Doanh nghiệp / Cộng đồng / Cựu SV)
  if (loaiRow.isNgoaiTruong || id === 16 || id === 17 || id === 19 || name.includes('doanh nghiệp') || name.includes('cựu sinh viên') || name.includes('cộng đồng')) {
    return {
      audienceType: 'external',
      educationLevelScope: 'all',
      scopeType: 'general',
      allowedHeIds: null
    };
  }

  // Phiếu Giảng viên (ID=13)
  if (loaiRow.Giang_vien === true || id === 13) {
    return {
      audienceType: 'lecturer',
      educationLevelScope: 'all',
      scopeType: 'general',
      allowedHeIds: null
    };
  }

  // Phiếu Cán bộ quản lý - Chuyên viên - Nhân viên (ID=12)
  if (loaiRow.Can_bo === true || id === 12) {
    return {
      audienceType: 'staff',
      educationLevelScope: 'all',
      scopeType: 'general',
      allowedHeIds: null
    };
  }

  // Phiếu Sinh viên đánh giá học phần (ID=14) -> mặc định hệ Đại học
  if (loaiRow.IsKhaoSatMonHoc === true || id === 14) {
    return {
      audienceType: 'student',
      educationLevelScope: 'undergraduate',
      scopeType: 'course_evaluation',
      allowedHeIds: null
    };
  }

  // Phiếu Sinh viên trước tốt nghiệp (ID=15) -> hệ Đại học
  if (id === 15 || name.includes('trước tốt nghiệp')) {
    return {
      audienceType: 'student',
      educationLevelScope: 'undergraduate',
      scopeType: 'graduation',
      allowedHeIds: null
    };
  }

  // Các phiếu Sinh viên khác (ID=18 tình nguyện...)
  return {
    audienceType: 'student',
    educationLevelScope: 'undergraduate',
    scopeType: 'general',
    allowedHeIds: null
  };
}

/**
 * Kiểm tra người dùng có ĐÚNG ĐỐI TƯỢNG và ĐÚNG HỆ ĐÀO TẠO của đợt khảo sát không.
 * Đảm bảo tuyệt đối:
 * - SV Đại học không thấy phiếu Sau đại học (SĐH)
 * - Học viên SĐH (Thạc sĩ / Tiến sĩ) không thấy phiếu Đại học
 * - Giảng viên & Cán bộ/Chuyên viên nhận đúng phiếu của vai trò mình
 */
function isUserEligibleForCampaign(userProfile = {}, campaign = {}, now = new Date()) {
  if (!userProfile || !campaign) return false;
  if (campaign.status !== 'active') return false;

  const startAt = campaign.startAt ? new Date(campaign.startAt) : null;
  const endAt = campaign.endAt ? new Date(campaign.endAt) : null;
  if (startAt && now < startAt) return false;
  if (endAt && now > endAt) return false;

  const role = String(userProfile.role || '').toLowerCase();
  const isStudentAccount = role === 'student';
  const isStaffAccount = role === 'lecturer' || role === 'staff';
  const isLecturer = isStaffAccount && userProfile.isGiangVien !== false;
  const isAdminStaff = isStaffAccount && userProfile.isGiangVien === false;
  const eduLevel = userProfile.educationLevel || classifyEducationLevel(userProfile);

  const audience = String(campaign.audienceType || 'all');
  if (audience === 'student') {
    if (!isStudentAccount) return false;
    // Nếu campaign không set educationLevelScope khác, mặc định chỉ dành cho ĐH
    if (campaign.educationLevelScope === 'postgraduate') return false;
    if (eduLevel !== 'undergraduate' && campaign.educationLevelScope !== 'all') return false;
  } else if (audience === 'postgraduate') {
    if (!isStudentAccount) return false;
    if (eduLevel !== 'postgraduate') return false;
  } else if (audience === 'lecturer') {
    if (!isLecturer) return false;
  } else if (audience === 'staff') {
    if (!isAdminStaff) return false;
  } else if (audience === 'external') {
    return false;
  } else if (audience === 'all') {
    if (!isStudentAccount && !isStaffAccount) return false;
  }

  // Kiểm tra thêm educationLevelScope cho tài khoản người học
  if (isStudentAccount) {
    const scope = String(campaign.educationLevelScope || 'all');
    if (scope === 'undergraduate' && eduLevel !== 'undergraduate') return false;
    if (scope === 'postgraduate' && eduLevel !== 'postgraduate') return false;

    // Lọc chính xác theo danh sách ID_he nếu đợt có chỉ định
    if (Array.isArray(campaign.allowedHeIds) && campaign.allowedHeIds.length > 0) {
      const allowedSet = new Set(campaign.allowedHeIds.map((x) => Number(x)));
      if (!allowedSet.has(Number(userProfile.heId || 0))) return false;
    }

    // Lọc theo Khóa học (VD: K55, K56) nếu đợt có chỉ định
    if (Array.isArray(campaign.targetCohorts) && campaign.targetCohorts.length > 0) {
      const cohortSet = new Set(campaign.targetCohorts.map((x) => Number(String(x).replace(/\D/g, ''))));
      const userCohort = Number(String(userProfile.cohort || '').replace(/\D/g, ''));
      if (!userCohort || !cohortSet.has(userCohort)) return false;
    }

    // Lọc riêng SV năm cuối / sắp tốt nghiệp
    if (campaign.onlyGraduating && !userProfile.isGraduating) return false;
  }

  return true;
}

/**
 * Chấm điểm trung bình & đánh giá chất lượng phiếu (chống tích bừa / đánh giá đối phó)
 * - Trả về { avgScore, qualityFlag, normalizedAnswers, missingRequiredCodes }
 */
function evaluateResponseQuality({ answers = [], questions = [], durationSeconds = null } = {}) {
  const answerById = new Map();
  const answerByCode = new Map();
  for (const a of answers || []) {
    if (a.questionId) answerById.set(String(a.questionId), a);
    if (a.questionCode) answerByCode.set(String(a.questionCode), a);
  }

  const missingRequiredCodes = [];
  const normalizedAnswers = [];
  const scoredValues = [];

  for (const q of questions || []) {
    const ans = answerById.get(String(q.id)) || (q.questionCode ? answerByCode.get(String(q.questionCode)) : null);
    const hasVal =
      ans &&
      ((ans.value !== undefined && ans.value !== null && String(ans.value).trim() !== '') ||
        (Array.isArray(ans.values) && ans.values.length > 0) ||
        (ans.textValue && String(ans.textValue).trim() !== ''));

    if (q.isRequired && !hasVal) {
      missingRequiredCodes.push(q.questionCode || q.id);
    }

    let numericScore = null;
    if (hasVal && q.isScored !== false && q.questionType !== 'text') {
      if (ans.score != null && Number.isFinite(Number(ans.score))) {
        numericScore = Number(ans.score);
      } else if (Array.isArray(q.optionsJson) && q.optionsJson.length > 0) {
        const matched = q.optionsJson.find((opt) => String(opt.value) === String(ans.value) || String(opt.label) === String(ans.value));
        if (matched && matched.score != null && Number.isFinite(Number(matched.score))) {
          numericScore = Number(matched.score);
        }
      }
      if (numericScore == null && Number.isFinite(Number(ans.value))) {
        const n = Number(ans.value);
        if (n >= 1 && n <= 10) numericScore = n;
      }
      if (numericScore != null) {
        scoredValues.push(numericScore);
      }
    }

    if (hasVal) {
      normalizedAnswers.push({
        questionId: q.id || null,
        questionCode: q.questionCode || null,
        sectionTitle: q.sectionTitle || null,
        value: ans.value !== undefined ? ans.value : (ans.values || null),
        score: numericScore,
        textValue: ans.textValue ? String(ans.textValue).trim().slice(0, 1500) : null
      });
    }
  }

  const avgScore =
    scoredValues.length > 0
      ? Math.round((scoredValues.reduce((s, v) => s + v, 0) / scoredValues.length) * 100) / 100
      : null;

  let qualityFlag = 'valid';
  const dur = durationSeconds != null && Number.isFinite(Number(durationSeconds)) ? Number(durationSeconds) : null;
  const uniqueScores = new Set(scoredValues);

  if (scoredValues.length >= 8 && dur !== null && dur > 0 && dur < 8) {
    qualityFlag = 'suspect_fast';
  } else if (scoredValues.length >= 8 && uniqueScores.size === 1 && (dur === null || dur < 20)) {
    qualityFlag = 'suspect_straightline';
  }

  return {
    avgScore,
    qualityFlag,
    normalizedAnswers,
    missingRequiredCodes,
    scoredCount: scoredValues.length
  };
}

/**
 * Đảm bảo payload ghi vào bảng SurveyResponses TUYỆT ĐỐI KHÔNG chứa trường định danh cá nhân
 */
function buildAnonymousResponsePayload({
  campaignId,
  templateId,
  targetKey,
  targetType,
  targetName,
  targetMeta,
  respondentGroup,
  answersJson,
  avgScore,
  openFeedback,
  durationSeconds,
  qualityFlag
}) {
  return {
    campaignId,
    templateId,
    targetKey: String(targetKey || 'general'),
    targetType: String(targetType || 'general'),
    targetName: String(targetName || 'Khảo sát chung').slice(0, 300),
    targetMetaJson: targetMeta && typeof targetMeta === 'object' ? targetMeta : null,
    respondentGroup: String(respondentGroup || 'undergraduate'),
    answersJson: Array.isArray(answersJson) ? answersJson : [],
    avgScore: avgScore != null ? Number(avgScore) : null,
    openFeedback: openFeedback ? String(openFeedback).trim().slice(0, 2000) : null,
    durationSeconds: durationSeconds != null ? Math.max(0, Math.round(Number(durationSeconds))) : null,
    qualityFlag: ['valid', 'suspect_fast', 'suspect_straightline'].includes(qualityFlag) ? qualityFlag : 'valid',
    submittedAt: new Date()
  };
}

/**
 * Parse 1 dòng CSV có hỗ trợ dấu ngoặc kép "..."
 */
function parseCsvLine(line) {
  const result = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

/**
 * Chuẩn hóa bộ câu hỏi import từ JSON hoặc CSV
 * Hỗ trợ các cột CSV: sectionTitle,questionCode,questionText,questionType,options,isRequired,isScored
 * (options phân tách bằng dấu `|`, VD: "1:Rất không hài lòng|2:Không hài lòng|...|5:Rất hài lòng")
 */
function parseImportedTemplatePayload(payload = {}) {
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('Thiếu tiêu đề bộ câu hỏi (title)');

  const rawQuestions = [];

  if (Array.isArray(payload.questions) && payload.questions.length > 0) {
    for (let i = 0; i < payload.questions.length; i++) {
      const q = payload.questions[i] || {};
      const text = String(q.questionText || q.text || q.Cau_hoi || '').trim();
      if (!text) continue;
      const qType = ['likert_5', 'single_choice', 'multi_choice', 'rating_5', 'text'].includes(q.questionType)
        ? q.questionType
        : 'likert_5';
      let options = Array.isArray(q.options) ? q.options : Array.isArray(q.optionsJson) ? q.optionsJson : null;
      if (!options && (qType === 'likert_5' || qType === 'rating_5')) {
        options = DEFAULT_LIKERT_5_OPTIONS;
      }
      rawQuestions.push({
        sectionCode: q.sectionCode || null,
        sectionTitle: String(q.sectionTitle || q.section || 'Nội dung đánh giá').trim(),
        questionCode: String(q.questionCode || q.code || `Q${i + 1}`).trim(),
        questionText: text,
        questionType: qType,
        optionsJson: options || [],
        isRequired: q.isRequired !== false,
        isScored: qType === 'text' ? false : q.isScored !== false,
        allowOtherText: Boolean(q.allowOtherText),
        sortOrder: i + 1
      });
    }
  } else if (typeof payload.csvText === 'string' && payload.csvText.trim()) {
    const cleanCsv = payload.csvText.replace(/^\uFEFF/, '');
    const lines = cleanCsv.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) throw new Error('File CSV cần có dòng tiêu đề và ít nhất 1 câu hỏi');

    const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
    const idxOf = (names) => headers.findIndex((h) => names.includes(h));
    const iSec = idxOf(['sectiontitle', 'section', 'nhom', 'tieu_de']);
    const iCode = idxOf(['questioncode', 'code', 'ma', 'ky_hieu']);
    const iText = idxOf(['questiontext', 'question', 'cau_hoi', 'noi_dung']);
    const iType = idxOf(['questiontype', 'type', 'loai']);
    const iOpts = idxOf(['options', 'lua_chon', 'dap_an']);
    const iReq = idxOf(['isrequired', 'required', 'bat_buoc']);
    const iScored = idxOf(['isscored', 'scored', 'tinh_diem']);

    if (iText < 0) throw new Error('File CSV thiếu cột nội dung câu hỏi (questionText / cau_hoi)');

    for (let r = 1; r < lines.length; r++) {
      const cols = parseCsvLine(lines[r]);
      const text = cols[iText] || '';
      if (!text) continue;
      const qTypeRaw = iType >= 0 ? (cols[iType] || '').toLowerCase() : 'likert_5';
      const qType = ['likert_5', 'single_choice', 'multi_choice', 'rating_5', 'text'].includes(qTypeRaw)
        ? qTypeRaw
        : 'likert_5';

      let options = [];
      if (iOpts >= 0 && cols[iOpts]) {
        options = cols[iOpts].split('|').map((item, idx) => {
          const parts = item.split(':');
          if (parts.length >= 2 && Number.isFinite(Number(parts[0]))) {
            const sc = Number(parts[0]);
            return { value: String(sc), label: parts.slice(1).join(':').trim(), score: sc };
          }
          return { value: String(idx + 1), label: item.trim(), score: idx + 1 };
        });
      } else if (qType === 'likert_5' || qType === 'rating_5') {
        options = DEFAULT_LIKERT_5_OPTIONS;
      }

      rawQuestions.push({
        sectionCode: null,
        sectionTitle: (iSec >= 0 && cols[iSec]) ? cols[iSec] : 'Nội dung đánh giá',
        questionCode: (iCode >= 0 && cols[iCode]) ? cols[iCode] : `Q${r}`,
        questionText: text,
        questionType: qType,
        optionsJson: options,
        isRequired: iReq >= 0 ? !['0', 'false', 'no', 'khong'].includes((cols[iReq] || '').toLowerCase()) : true,
        isScored: qType === 'text' ? false : (iScored >= 0 ? !['0', 'false', 'no', 'khong'].includes((cols[iScored] || '').toLowerCase()) : true),
        allowOtherText: false,
        sortOrder: rawQuestions.length + 1
      });
    }
  }

  if (rawQuestions.length === 0) {
    throw new Error('Bộ câu hỏi phải có ít nhất 1 câu hỏi hợp lệ');
  }

  const validAudiences = ['student', 'postgraduate', 'lecturer', 'staff', 'external', 'all'];
  const validLevels = ['all', 'undergraduate', 'postgraduate'];
  const validScopes = ['course_evaluation', 'support_unit', 'general', 'graduation'];

  const audienceType = validAudiences.includes(payload.audienceType) ? payload.audienceType : 'student';
  const educationLevelScope = validLevels.includes(payload.educationLevelScope)
    ? payload.educationLevelScope
    : audienceType === 'postgraduate'
    ? 'postgraduate'
    : audienceType === 'student'
    ? 'undergraduate'
    : 'all';
  const scopeType = validScopes.includes(payload.scopeType) ? payload.scopeType : 'general';

  const code = String(payload.code || `IMPORT_${Date.now()}`)
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '_')
    .slice(0, 80);

  return {
    code,
    title: title.slice(0, 500),
    description: payload.description ? String(payload.description).trim() : null,
    sourceType: 'imported',
    audienceType,
    educationLevelScope,
    scopeType,
    questions: rawQuestions
  };
}

function normalizeSemesterNumber(semester) {
  if (semester == null) return null;
  const m = String(semester).match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
}

function normalizeSchoolYearKey(schoolYear) {
  if (!schoolYear) return '';
  return String(schoolYear).trim().replace(/_/g, '-');
}

/**
 * Áp dụng chế tài khóa điểm học phần (lock_course_grade) lên danh sách bảng điểm nhiều học kỳ (/api/grades/all).
 * Môn học thuộc học kỳ/năm học có đợt khảo sát lock_course_grade đang mở và CHƯA hoàn thành (App + Web Trường)
 * sẽ bị che điểm thành phần & tổng kết cho đến khi SV nộp phiếu.
 */
function applyCourseGradeSurveyLocks(semesterGroups = [], pendingSurveys = null) {
  const campaigns = Array.isArray(pendingSurveys?.campaigns) ? pendingSurveys.campaigns : [];
  const lockCampaigns = campaigns.filter(
    (c) => c && c.enforcementMode === 'lock_course_grade' && c.scopeType === 'course_evaluation'
  );

  if (lockCampaigns.length === 0 || !Array.isArray(semesterGroups) || semesterGroups.length === 0) {
    return { groups: semesterGroups, lockedCoursesCount: 0 };
  }

  // Gom các môn chưa khảo sát theo khóa (schoolYear, semesterNum)
  const pendingLockEntries = [];
  for (const camp of lockCampaigns) {
    const campYear = normalizeSchoolYearKey(camp.schoolYear);
    const campSem = normalizeSemesterNumber(camp.semester);
    const targets = Array.isArray(camp.targets) ? camp.targets : [];
    for (const t of targets) {
      if (t.completed) continue;
      const meta = t.metaJson || {};
      const tYear = normalizeSchoolYearKey(meta.schoolYear || campYear);
      const tSem = normalizeSemesterNumber(meta.semester != null ? meta.semester : campSem);
      const code = String(meta.courseCode || '').trim().toUpperCase();
      const name = String(meta.courseName || t.targetName || '').trim().toLowerCase();
      if (!code && !name) continue;
      pendingLockEntries.push({
        year: tYear,
        sem: tSem,
        code,
        name,
        campaignId: camp.id,
        campaignTitle: camp.title || 'Khảo sát học phần'
      });
    }
  }

  if (pendingLockEntries.length === 0) {
    return { groups: semesterGroups, lockedCoursesCount: 0 };
  }

  let lockedCoursesCount = 0;
  const maskedGroups = semesterGroups.map((group) => {
    const gYear = normalizeSchoolYearKey(group.schoolYear);
    const gSem = normalizeSemesterNumber(group.semester);
    const courses = Array.isArray(group.courses) ? group.courses : [];

    const maskedCourses = courses.map((course) => {
      const plain = typeof course?.toJSON === 'function' ? course.toJSON() : { ...course };
      const cCode = String(plain.courseCode || '').trim().toUpperCase();
      const cName = String(plain.courseName || '').trim().toLowerCase();

      const matched = pendingLockEntries.find((entry) => {
        if (entry.year && gYear && entry.year !== gYear) return false;
        if (entry.sem != null && gSem != null && entry.sem !== gSem) return false;
        if (entry.code && cCode && entry.code === cCode) return true;
        if (entry.name && cName && entry.name === cName) return true;
        return false;
      });

      if (!matched) {
        return { ...plain, surveyLocked: false };
      }

      lockedCoursesCount += 1;
      return {
        ...plain,
        processGrade: null,
        midtermGrade: null,
        finalGrade: null,
        totalGrade10: null,
        totalGrade4: null,
        letterGrade: null,
        surveyLocked: true,
        surveyCampaignId: matched.campaignId,
        surveyCampaignTitle: matched.campaignTitle,
        surveyMessage: 'Hoàn thành khảo sát học phần để mở khóa xem điểm'
      };
    });

    return {
      ...group,
      courses: maskedCourses
    };
  });

  return { groups: maskedGroups, lockedCoursesCount };
}

module.exports = {
  POSTGRADUATE_HE_IDS,
  UNDERGRADUATE_HE_IDS,
  DEFAULT_LIKERT_5_OPTIONS,
  DEFAULT_SATISFACTION_5_OPTIONS,
  classifyEducationLevel,
  mapQldgLoaiToMetadata,
  isUserEligibleForCampaign,
  evaluateResponseQuality,
  buildAnonymousResponsePayload,
  parseImportedTemplatePayload,
  applyCourseGradeSurveyLocks
};
