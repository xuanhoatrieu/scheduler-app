/**
 * Routes phân hệ Khảo sát & Đánh giá Chất lượng Đa Đối Tượng (TUAF Survey)
 * - surveyRouter (/api/surveys): cho Sinh viên (ĐH/SĐH), Giảng viên, CBVC, GVCN & BCN Khoa
 * - surveyAdminRouter (/api/admin/surveys): cho Admin Portal (Đồng bộ QLDG, Import bộ câu hỏi, Đợt, Báo cáo Excel)
 */
const express = require('express');
const authMiddleware = require('../middleware/auth');
const { createLecturerAccess } = require('../middleware/requireHomeroom');
const SurveyTemplate = require('../models/SurveyTemplate');
const SurveyQuestion = require('../models/SurveyQuestion');
const SurveyCampaign = require('../models/SurveyCampaign');
const SurveyTarget = require('../models/SurveyTarget');
const FacultyLeader = require('../models/FacultyLeader');
const { getPool } = require('../services/namvietConnector');
const tuafQueries = require('../services/tuafQueries');
const { requireHomeroomOf } = createLecturerAccess({ getPool, tuafQueries });
const {
  syncQldgTemplatesToPostgres,
  importTemplateToPostgres,
  fetchSupportUnitsFromTuaf,
  fetchEducationSystemsFromTuaf
} = require('../services/surveySyncService');
const {
  getPendingSurveysForUser,
  submitSurveyResponse,
  getHomeroomSurveyProgress,
  getFacultySurveyProgress
} = require('../services/surveyService');
const {
  getCampaignAnalytics,
  exportCampaignReportXlsx,
  sendSurveyDeadlineReminders
} = require('../services/surveyAnalyticsService');

const surveyRouter = express.Router();
const surveyAdminRouter = express.Router();

// =========================================================================
// 1. USER ENDPOINTS (/api/surveys) — SV (ĐH / SĐH), Giảng viên, CBVC
// =========================================================================

/**
 * GET /api/surveys/my-pending
 * Lấy danh sách đợt & phiếu khảo sát đúng đối tượng, đúng hệ đào tạo (ĐH vs SĐH, GV vs CBVC)
 */
surveyRouter.get('/my-pending', authMiddleware, async (req, res) => {
  try {
    const pool = await getPool().catch(() => null);
    const data = await getPendingSurveysForUser(req.user, pool);
    res.json({ success: true, data });
  } catch (err) {
    console.error('❌ [Survey /my-pending] Error:', err.message);
    res.status(500).json({ success: false, message: 'Không thể tải danh sách khảo sát.', error: err.message });
  }
});

/**
 * GET /api/surveys/campaigns/:id/form
 * Lấy cấu trúc bộ câu hỏi của 1 đợt khảo sát
 */
surveyRouter.get('/campaigns/:id/form', authMiddleware, async (req, res) => {
  try {
    const campaign = await SurveyCampaign.findByPk(req.params.id, {
      include: [{ model: SurveyTemplate, as: 'template' }]
    });
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy đợt khảo sát!' });
    }
    const questions = await SurveyQuestion.findAll({
      where: { templateId: campaign.templateId },
      order: [['sortOrder', 'ASC']]
    });

    res.json({
      success: true,
      data: {
        campaign: {
          id: campaign.id,
          code: campaign.code,
          title: campaign.title,
          description: campaign.description || campaign.template?.description || '',
          scopeType: campaign.scopeType,
          enforcementMode: campaign.enforcementMode,
          minAnonymityThreshold: campaign.minAnonymityThreshold,
          endAt: campaign.endAt
        },
        questions
      }
    });
  } catch (err) {
    console.error('❌ [Survey /campaigns/:id/form] Error:', err.message);
    res.status(500).json({ success: false, message: 'Không thể tải câu hỏi khảo sát.', error: err.message });
  }
});

/**
 * POST /api/surveys/campaigns/:id/submit
 * Nộp phiếu khảo sát theo kiến trúc ẨN DANH 2 LỚP -> tự động mở khóa điểm/tiện ích real-time
 */
surveyRouter.post('/campaigns/:id/submit', authMiddleware, async (req, res) => {
  try {
    const pool = await getPool().catch(() => null);
    const {
      targetKey = 'general',
      targetType = 'general',
      targetName = '',
      targetMeta = null,
      tuafMonId = null,
      answers = [],
      openFeedback = '',
      durationSeconds = null
    } = req.body || {};

    const result = await submitSurveyResponse({
      user: req.user,
      campaignId: req.params.id,
      targetKey,
      targetType,
      targetName,
      targetMeta,
      tuafMonId,
      answers,
      openFeedback,
      durationSeconds,
      pool
    });

    res.status(201).json({
      success: true,
      message: 'Cảm ơn bạn đã hoàn thành khảo sát! Kết quả được lưu ẩn danh tuyệt đối và quyền xem điểm/tiện ích đã được mở ngay.',
      data: result
    });
  } catch (err) {
    const code = err.status || 500;
    if (code >= 500) console.error('❌ [Survey /submit] Error:', err.message);
    res.status(code).json({ success: false, message: err.message || 'Không thể gửi phiếu khảo sát.' });
  }
});

/**
 * GET /api/surveys/homeroom/:idLop/progress
 * Báo cáo tiến độ hoàn thành khảo sát của sinh viên lớp chủ nhiệm (chỉ cho GVCN, không lộ nội dung trả lời)
 */
surveyRouter.get('/homeroom/:idLop/progress', authMiddleware, requireHomeroomOf, async (req, res) => {
  try {
    const pool = await getPool();
    const data = await getHomeroomSurveyProgress(pool, parseInt(req.params.idLop, 10), req.query.campaignId || null);
    res.json({ success: true, data });
  } catch (err) {
    console.error('❌ [Survey /homeroom/progress] Error:', err.message);
    res.status(500).json({ success: false, message: 'Không thể tải tiến độ khảo sát của lớp.', error: err.message });
  }
});

/**
 * GET /api/surveys/faculty/progress
 * Báo cáo tiến độ tham gia khảo sát theo Khoa (dành cho Ban Chủ nhiệm Khoa)
 */
surveyRouter.get('/faculty/progress', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'lecturer') {
      return res.status(403).json({ success: false, message: 'Chức năng dành cho Giảng viên / Ban Chủ nhiệm Khoa.' });
    }
    const leaderRow = await FacultyLeader.findOne({
      where: { leaderUsername: req.user.username, isActive: true }
    });
    if (!leaderRow) {
      return res.status(403).json({ success: false, message: 'Tài khoản chưa được phân quyền Ban Chủ nhiệm Khoa.' });
    }
    const data = await getFacultySurveyProgress(leaderRow.facultyName, req.query.campaignId || null);
    res.json({ success: true, data });
  } catch (err) {
    console.error('❌ [Survey /faculty/progress] Error:', err.message);
    res.status(500).json({ success: false, message: 'Không thể tải tiến độ khảo sát của Khoa.', error: err.message });
  }
});

// =========================================================================
// 2. ADMIN ENDPOINTS (/api/admin/surveys) — Quản trị & Kiểm định Chất lượng
// =========================================================================

/**
 * GET /api/admin/surveys/meta
 * Danh mục Hệ đào tạo (dmHe) + Đơn vị phục vụ (HR_DM_DONVIQUANLY) từ CSDL trường
 */
surveyAdminRouter.get('/meta', async (req, res) => {
  try {
    const pool = await getPool();
    const [educationSystems, supportUnits] = await Promise.all([
      fetchEducationSystemsFromTuaf(pool),
      fetchSupportUnitsFromTuaf(pool, { onlySupportDepartments: false })
    ]);
    res.json({ success: true, data: { educationSystems, supportUnits } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/admin/surveys/templates/sync-qldg
 * Đồng bộ 9 bộ câu hỏi chuẩn từ QLDG_* trên CSDL TUAF (chỉ đọc) vào PostgreSQL
 */
surveyAdminRouter.post('/templates/sync-qldg', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await syncQldgTemplatesToPostgres(pool);
    res.json({
      success: true,
      message: `Đã đồng bộ thành công ${result.syncedTemplates} mẫu phiếu và ${result.syncedQuestions} câu hỏi từ hệ thống QLDG của Trường.`,
      data: result
    });
  } catch (err) {
    console.error('❌ [Admin Survey sync-qldg] Error:', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/admin/surveys/templates/import
 * Import bộ câu hỏi mới từ JSON hoặc CSV
 */
surveyAdminRouter.post('/templates/import', async (req, res) => {
  try {
    const result = await importTemplateToPostgres(req.body || {});
    res.status(201).json({
      success: true,
      message: `Đã import bộ câu hỏi "${result.template.title}" (${result.questionCount} câu hỏi).`,
      data: result
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/admin/surveys/templates
 * Danh sách tất cả bộ câu hỏi (từ QLDG + Import)
 */
surveyAdminRouter.get('/templates', async (req, res) => {
  try {
    const templates = await SurveyTemplate.findAll({
      include: [{ model: SurveyQuestion, as: 'questions', attributes: ['id'] }],
      order: [['createdAt', 'DESC']]
    });
    res.json({
      success: true,
      data: templates.map((t) => ({
        ...t.toJSON(),
        questionCount: (t.questions || []).length,
        questions: undefined
      }))
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/admin/surveys/templates/:id/questions
 */
surveyAdminRouter.get('/templates/:id/questions', async (req, res) => {
  try {
    const questions = await SurveyQuestion.findAll({
      where: { templateId: req.params.id },
      order: [['sortOrder', 'ASC']]
    });
    res.json({ success: true, data: questions });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PUT /api/admin/surveys/templates/:id
 * Chỉnh sửa thông tin bộ câu hỏi (tiêu đề, mô tả, đối tượng, hệ đào tạo, trạng thái) — App Mobile nhận ngay không cần update!
 */
surveyAdminRouter.put('/templates/:id', async (req, res) => {
  try {
    const tpl = await SurveyTemplate.findByPk(req.params.id);
    if (!tpl) return res.status(404).json({ success: false, message: 'Không tìm thấy bộ câu hỏi.' });
    const allowed = ['title', 'description', 'audienceType', 'educationLevelScope', 'scopeType', 'isActive'];
    const patch = {};
    for (const f of allowed) {
      if (req.body[f] !== undefined) patch[f] = req.body[f];
    }
    await tpl.update(patch);
    res.json({ success: true, message: 'Đã cập nhật bộ câu hỏi.', data: tpl });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/admin/surveys/templates/:id/questions
 * Thêm 1 câu hỏi mới trực tiếp vào bộ câu hỏi trên Admin Portal
 */
surveyAdminRouter.post('/templates/:id/questions', async (req, res) => {
  try {
    const tpl = await SurveyTemplate.findByPk(req.params.id);
    if (!tpl) return res.status(404).json({ success: false, message: 'Không tìm thấy bộ câu hỏi.' });
    const {
      sectionCode = null,
      sectionTitle = 'Nội dung đánh giá',
      questionCode = '',
      questionText = '',
      questionType = 'likert_5',
      optionsJson = null,
      isRequired = true,
      isScored = true,
      sortOrder = null
    } = req.body || {};

    if (!String(questionText).trim()) {
      return res.status(400).json({ success: false, message: 'Nội dung câu hỏi không được để trống.' });
    }
    const maxOrder = (await SurveyQuestion.max('sortOrder', { where: { templateId: tpl.id } })) || 0;
    const { DEFAULT_LIKERT_5_OPTIONS } = require('../utils/surveyRules');
    const finalOptions = Array.isArray(optionsJson)
      ? optionsJson
      : questionType === 'likert_5' || questionType === 'rating_5'
      ? DEFAULT_LIKERT_5_OPTIONS
      : [];

    const created = await SurveyQuestion.create({
      templateId: tpl.id,
      sectionCode,
      sectionTitle: String(sectionTitle).trim(),
      questionCode: String(questionCode || maxOrder + 1).trim(),
      questionText: String(questionText).trim(),
      questionType,
      optionsJson: finalOptions,
      isRequired: Boolean(isRequired),
      isScored: questionType === 'text' ? false : Boolean(isScored),
      sortOrder: sortOrder != null ? Number(sortOrder) : maxOrder + 1
    });
    res.status(201).json({ success: true, message: 'Đã thêm câu hỏi mới.', data: created });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * PUT /api/admin/surveys/questions/:qId
 * Sửa trực tiếp nội dung, nhóm, loại câu hỏi, bắt buộc/tính điểm, thứ tự hoặc thang đo của 1 câu hỏi
 */
surveyAdminRouter.put('/questions/:qId', async (req, res) => {
  try {
    const q = await SurveyQuestion.findByPk(req.params.qId);
    if (!q) return res.status(404).json({ success: false, message: 'Không tìm thấy câu hỏi.' });
    const allowed = [
      'sectionCode', 'sectionTitle', 'questionCode', 'questionText',
      'questionType', 'optionsJson', 'isRequired', 'isScored', 'allowOtherText', 'sortOrder'
    ];
    const patch = {};
    for (const f of allowed) {
      if (req.body[f] !== undefined) patch[f] = req.body[f];
    }
    await q.update(patch);
    res.json({ success: true, message: 'Đã lưu chỉnh sửa câu hỏi (App Mobile tự cập nhật ngay).', data: q });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * DELETE /api/admin/surveys/questions/:qId
 * Xóa 1 câu hỏi khỏi bộ câu hỏi
 */
surveyAdminRouter.delete('/questions/:qId', async (req, res) => {
  try {
    const q = await SurveyQuestion.findByPk(req.params.qId);
    if (!q) return res.status(404).json({ success: false, message: 'Không tìm thấy câu hỏi.' });
    await q.destroy();
    res.json({ success: true, message: 'Đã xóa câu hỏi.' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/admin/surveys/campaigns
 */
surveyAdminRouter.get('/campaigns', async (req, res) => {
  try {
    const campaigns = await SurveyCampaign.findAll({
      include: [
        { model: SurveyTemplate, as: 'template', attributes: ['id', 'code', 'title', 'sourceType'] },
        { model: SurveyTarget, as: 'targets' }
      ],
      order: [['createdAt', 'DESC']]
    });
    res.json({ success: true, data: campaigns });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/admin/surveys/campaigns
 * Tạo mới 1 đợt khảo sát (gắn bộ câu hỏi + đối tượng + hệ đào tạo ĐH/SĐH + chế tài + danh sách đơn vị phục vụ nếu có)
 */
surveyAdminRouter.post('/campaigns', async (req, res) => {
  try {
    const {
      code,
      title,
      description = '',
      templateId,
      audienceType = 'student',
      educationLevelScope = 'undergraduate',
      allowedHeIds = null,
      targetCohorts = null,
      onlyGraduating = false,
      scopeType = 'course_evaluation',
      semester = null,
      schoolYear = null,
      startAt,
      endAt,
      status = 'active',
      enforcementMode = 'soft_nudge',
      minAnonymityThreshold = 5,
      targets = []
    } = req.body || {};

    if (!title || !templateId || !startAt || !endAt) {
      return res.status(400).json({ success: false, message: 'Thiếu thông tin bắt buộc (title, templateId, startAt, endAt).' });
    }

    const cleanCode = String(code || `KS_${Date.now()}`)
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '_')
      .slice(0, 100);

    const campaign = await SurveyCampaign.create({
      code: cleanCode,
      title: String(title).trim(),
      description: String(description || '').trim() || null,
      templateId,
      audienceType,
      educationLevelScope,
      allowedHeIds: Array.isArray(allowedHeIds) && allowedHeIds.length > 0 ? allowedHeIds.map(Number) : null,
      targetCohorts: Array.isArray(targetCohorts) && targetCohorts.length > 0 ? targetCohorts.map(Number) : null,
      onlyGraduating: Boolean(onlyGraduating),
      scopeType,
      semester: semester != null && semester !== '' ? Number(semester) : null,
      schoolYear: schoolYear ? String(schoolYear).trim() : null,
      startAt: new Date(startAt),
      endAt: new Date(endAt),
      status,
      enforcementMode,
      minAnonymityThreshold: Math.max(1, Number(minAnonymityThreshold) || 5),
      createdBy: 'admin'
    });

    if (Array.isArray(targets) && targets.length > 0) {
      await SurveyTarget.bulkCreate(
        targets.map((t, idx) => ({
          campaignId: campaign.id,
          targetKey: String(t.targetKey || `target_${idx + 1}`),
          targetType: t.targetType || 'support_unit',
          targetName: String(t.targetName || t.name || '').trim(),
          targetSubTitle: t.targetSubTitle || null,
          tuafRefId: t.tuafRefId ? String(t.tuafRefId) : null,
          metaJson: t.metaJson || null
        }))
      );
    }

    res.status(201).json({ success: true, message: 'Đã tạo đợt khảo sát thành công!', data: campaign });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * PUT /api/admin/surveys/campaigns/:id
 * Cập nhật trạng thái đợt (draft/active/closed), chế tài hoặc thời gian
 */
surveyAdminRouter.put('/campaigns/:id', async (req, res) => {
  try {
    const camp = await SurveyCampaign.findByPk(req.params.id);
    if (!camp) return res.status(404).json({ success: false, message: 'Không tìm thấy đợt khảo sát.' });

    const allowedFields = [
      'title', 'description', 'status', 'enforcementMode', 'startAt', 'endAt',
      'audienceType', 'educationLevelScope', 'allowedHeIds', 'targetCohorts',
      'onlyGraduating', 'semester', 'schoolYear', 'minAnonymityThreshold'
    ];
    const patch = {};
    for (const f of allowedFields) {
      if (req.body[f] !== undefined) patch[f] = req.body[f];
    }
    await camp.update(patch);
    res.json({ success: true, message: 'Đã cập nhật đợt khảo sát.', data: camp });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/admin/surveys/campaigns/:id/analytics
 * Báo cáo thống kê ẩn danh (hỗ trợ ?excludeFlagged=true lọc phiếu tích bừa)
 */
surveyAdminRouter.get('/campaigns/:id/analytics', async (req, res) => {
  try {
    const excludeFlagged = req.query.excludeFlagged === 'true' || req.query.excludeFlagged === '1';
    const [analytics, progress] = await Promise.all([
      getCampaignAnalytics(req.params.id, { excludeFlagged }),
      getFacultySurveyProgress(null, req.params.id)
    ]);
    if (!analytics) return res.status(404).json({ success: false, message: 'Không tìm thấy đợt khảo sát.' });
    res.json({ success: true, data: { ...analytics, participationProgress: progress } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/admin/surveys/campaigns/:id/export
 * Xuất file Excel (.xlsx) chuẩn hồ sơ kiểm định chất lượng
 */
surveyAdminRouter.get('/campaigns/:id/export', async (req, res) => {
  try {
    const excludeFlagged = req.query.excludeFlagged === 'true' || req.query.excludeFlagged === '1';
    const exported = await exportCampaignReportXlsx(req.params.id, { excludeFlagged });
    if (!exported) return res.status(404).json({ success: false, message: 'Không tìm thấy đợt khảo sát.' });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.send(exported.buffer);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/admin/surveys/reminders/send
 * Kích hoạt gửi nhắc hạn khảo sát thủ công
 */
surveyAdminRouter.post('/reminders/send', async (req, res) => {
  try {
    const result = await sendSurveyDeadlineReminders();
    res.json({ success: true, message: `Đã xếp hàng ${result.queuedPushes} thông báo nhắc hạn khảo sát.`, data: result });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = { surveyRouter, surveyAdminRouter };
