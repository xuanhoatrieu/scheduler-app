/**
 * Dịch vụ Thống kê Khảo sát Ẩn danh, Xuất Excel chuẩn Kiểm định Chất lượng (`.xlsx`)
 * & Cron Job nhắc hạn Push + Email @tuaf.edu.vn
 */
const { Op } = require('sequelize');
const SurveyCampaign = require('../models/SurveyCampaign');
const SurveyQuestion = require('../models/SurveyQuestion');
const SurveyResponse = require('../models/SurveyResponse');
const SurveyParticipation = require('../models/SurveyParticipation');
const User = require('../models/User');
const DeviceToken = require('../models/DeviceToken');
const NotificationOutbox = require('../models/NotificationOutbox');
const { buildSingleSheetXlsx } = require('../utils/xlsxBuilder');

/**
 * Thống kê kết quả ẩn danh của 1 đợt khảo sát:
 * - Hỗ trợ lọc bỏ phiếu nghi vấn tích bừa (`excludeFlagged = true`)
 * - Tuân thủ ngưỡng ẩn danh `minAnonymityThreshold` (mặc định >= 5 phiếu mới hiển thị góp ý mở)
 */
async function getCampaignAnalytics(campaignId, { excludeFlagged = false, deps = {} } = {}) {
  const CampaignModel = deps.SurveyCampaign || SurveyCampaign;
  const QuestionModel = deps.SurveyQuestion || SurveyQuestion;
  const ResponseModel = deps.SurveyResponse || SurveyResponse;

  const campaign = await CampaignModel.findByPk(campaignId);
  if (!campaign) return null;

  const [questions, responses] = await Promise.all([
    QuestionModel.findAll({
      where: { templateId: campaign.templateId },
      order: [['sortOrder', 'ASC']]
    }),
    ResponseModel.findAll({
      where: { campaignId: campaign.id }
    })
  ]);

  const minThreshold = Math.max(1, Number(campaign.minAnonymityThreshold) || 5);
  const totalRaw = responses.length;
  const flaggedCount = responses.filter((r) => r.qualityFlag && r.qualityFlag !== 'valid').length;
  const validResponses = excludeFlagged
    ? responses.filter((r) => !r.qualityFlag || r.qualityFlag === 'valid')
    : responses;

  // Tổng hợp theo từng câu hỏi
  const qStatsMap = new Map();
  for (const q of questions) {
    qStatsMap.set(String(q.id), {
      questionId: q.id,
      questionCode: q.questionCode || '',
      sectionTitle: q.sectionTitle || '',
      questionText: q.questionText,
      questionType: q.questionType,
      count: 0,
      scoreSum: 0,
      scoredCount: 0,
      distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
    });
  }

  // Tổng hợp theo từng đối tượng được đánh giá (học phần / đơn vị phục vụ)
  const targetMap = new Map();
  let globalScoreSum = 0;
  let globalScoreCount = 0;

  for (const r of validResponses) {
    const tKey = String(r.targetKey || 'general');
    if (!targetMap.has(tKey)) {
      targetMap.set(tKey, {
        targetKey: tKey,
        targetType: r.targetType,
        targetName: r.targetName,
        responseCount: 0,
        scoreSum: 0,
        scoreCount: 0,
        openFeedbacks: []
      });
    }
    const tEntry = targetMap.get(tKey);
    tEntry.responseCount += 1;
    if (r.avgScore != null && Number.isFinite(Number(r.avgScore))) {
      tEntry.scoreSum += Number(r.avgScore);
      tEntry.scoreCount += 1;
      globalScoreSum += Number(r.avgScore);
      globalScoreCount += 1;
    }
    if (r.openFeedback && String(r.openFeedback).trim()) {
      tEntry.openFeedbacks.push(String(r.openFeedback).trim());
    }

    for (const ans of r.answersJson || []) {
      const qs = ans.questionId ? qStatsMap.get(String(ans.questionId)) : null;
      if (!qs) continue;
      qs.count += 1;
      if (ans.score != null && Number.isFinite(Number(ans.score))) {
        const sc = Number(ans.score);
        qs.scoreSum += sc;
        qs.scoredCount += 1;
        const bucket = Math.round(sc);
        if (bucket >= 1 && bucket <= 5) qs.distribution[bucket] += 1;
      }
    }
  }

  const questionStats = Array.from(qStatsMap.values()).map((q) => ({
    questionId: q.questionId,
    questionCode: q.questionCode,
    sectionTitle: q.sectionTitle,
    questionText: q.questionText,
    questionType: q.questionType,
    responseCount: q.count,
    avgScore: q.scoredCount > 0 ? Math.round((q.scoreSum / q.scoredCount) * 100) / 100 : null,
    distribution: q.distribution
  }));

  const targetStats = Array.from(targetMap.values())
    .map((t) => {
      const meetsAnonymity = t.responseCount >= minThreshold;
      return {
        targetKey: t.targetKey,
        targetType: t.targetType,
        targetName: t.targetName,
        responseCount: t.responseCount,
        avgScore: t.scoreCount > 0 ? Math.round((t.scoreSum / t.scoreCount) * 100) / 100 : null,
        anonymityProtected: !meetsAnonymity,
        openFeedbacks: meetsAnonymity ? t.openFeedbacks : []
      };
    })
    .sort((a, b) => (b.avgScore || 0) - (a.avgScore || 0));

  return {
    campaign: {
      id: campaign.id,
      code: campaign.code,
      title: campaign.title,
      audienceType: campaign.audienceType,
      educationLevelScope: campaign.educationLevelScope,
      scopeType: campaign.scopeType,
      enforcementMode: campaign.enforcementMode,
      minAnonymityThreshold: minThreshold,
      status: campaign.status,
      startAt: campaign.startAt,
      endAt: campaign.endAt
    },
    summary: {
      totalResponsesRaw: totalRaw,
      flaggedResponses: flaggedCount,
      analyzedResponses: validResponses.length,
      excludeFlagged: Boolean(excludeFlagged),
      overallAvgScore: globalScoreCount > 0 ? Math.round((globalScoreSum / globalScoreCount) * 100) / 100 : null,
      targetCount: targetStats.length
    },
    questionStats,
    targetStats
  };
}

/**
 * Xuất báo cáo kết quả khảo sát kiểm định chất lượng ra file Excel (.xlsx) thuần Node.js
 */
async function exportCampaignReportXlsx(campaignId, { excludeFlagged = false, deps = {} } = {}) {
  const analytics = await getCampaignAnalytics(campaignId, { excludeFlagged, deps });
  if (!analytics) return null;

  const summaryRows = [
    ['BÁO CÁO TỔNG HỢP KẾT QUẢ KHẢO SÁT (ẨN DANH — CHUẨN KIỂM ĐỊNH CHẤT LƯỢNG)'],
    ['Tên đợt khảo sát', analytics.campaign.title],
    ['Mã đợt', analytics.campaign.code, 'Đối tượng', analytics.campaign.audienceType, 'Hệ ĐT', analytics.campaign.educationLevelScope],
    ['Tổng số phiếu thu được', analytics.summary.totalResponsesRaw, 'Phiếu nghi vấn đối phó', analytics.summary.flaggedResponses, 'Số phiếu đưa vào tính toán', analytics.summary.analyzedResponses],
    ['Điểm trung bình chung (thang 5)', analytics.summary.overallAvgScore != null ? analytics.summary.overallAvgScore : '—', 'Ngưỡng ẩn danh góp ý mở', `>= ${analytics.campaign.minAnonymityThreshold} phiếu`],
    [],
    ['I. THỐNG KÊ THEO TỪNG TIÊU CHÍ / CÂU HỎI'],
    ['STT', 'Nhóm tiêu chí', 'Mã câu', 'Nội dung câu hỏi', 'Số lượt', 'Điểm TB', 'Mức 1', 'Mức 2', 'Mức 3', 'Mức 4', 'Mức 5']
  ];

  analytics.questionStats.forEach((q, idx) => {
    summaryRows.push([
      idx + 1,
      q.sectionTitle,
      q.questionCode,
      q.questionText,
      q.responseCount,
      q.avgScore != null ? q.avgScore : '',
      q.distribution[1] || 0,
      q.distribution[2] || 0,
      q.distribution[3] || 0,
      q.distribution[4] || 0,
      q.distribution[5] || 0
    ]);
  });

  summaryRows.push([]);
  summaryRows.push(['II. THỐNG KÊ THEO TỪNG ĐỐI TƯỢNG ĐƯỢC ĐÁNH GIÁ (HỌC PHẦN / ĐƠN VỊ PHỤC VỤ)']);
  summaryRows.push(['STT', 'Đối tượng được đánh giá', 'Loại', 'Số phiếu', 'Điểm TB', 'Góp ý mở (ẩn danh >= ngưỡng)']);

  analytics.targetStats.forEach((t, idx) => {
    summaryRows.push([
      idx + 1,
      t.targetName,
      t.targetType,
      t.responseCount,
      t.avgScore != null ? t.avgScore : '',
      t.anonymityProtected
        ? `(Ẩn góp ý mở do số phiếu < ${analytics.campaign.minAnonymityThreshold})`
        : t.openFeedbacks.join(' | ')
    ]);
  });

  const buffer = buildSingleSheetXlsx({
    sheetName: 'BaoCaoKhaoSat',
    rows: summaryRows
  });

  const safeCode = String(analytics.campaign.code || 'KhaoSat').replace(/[^a-zA-Z0-9_-]/g, '_');
  return {
    buffer,
    filename: `BaoCao_KhaoSat_${safeCode}.xlsx`,
    analytics
  };
}

/**
 * Cron nhắc hạn khảo sát (trước hạn 5 ngày và trước hạn 24h) cho các tài khoản đang có thiết bị nhận Push
 */
async function sendSurveyDeadlineReminders({ now = new Date(), deps = {} } = {}) {
  const CampaignModel = deps.SurveyCampaign || SurveyCampaign;
  const ParticipationModel = deps.SurveyParticipation || SurveyParticipation;
  const UserModel = deps.User || User;
  const DeviceModel = deps.DeviceToken || DeviceToken;
  const OutboxModel = deps.NotificationOutbox || NotificationOutbox;

  const activeCampaigns = await CampaignModel.findAll({
    where: {
      status: 'active',
      startAt: { [Op.lte]: now },
      endAt: { [Op.gte]: now }
    }
  });

  let queuedPushes = 0;
  for (const camp of activeCampaigns) {
    const hoursLeft = (new Date(camp.endAt).getTime() - now.getTime()) / (3600 * 1000);
    let milestone = null;
    if (hoursLeft <= 24) milestone = '24h';
    else if (hoursLeft <= 120 && hoursLeft > 96) milestone = '5d';
    if (!milestone) continue;

    const roleFilter =
      camp.audienceType === 'lecturer' || camp.audienceType === 'staff'
        ? { role: 'lecturer' }
        : camp.audienceType === 'student' || camp.audienceType === 'postgraduate'
        ? { role: 'student' }
        : { role: { [Op.in]: ['student', 'lecturer'] } };

    const [users, doneParts] = await Promise.all([
      UserModel.findAll({ where: roleFilter, attributes: ['id', 'username', 'role'] }),
      ParticipationModel.findAll({ where: { campaignId: camp.id }, attributes: ['userId'] })
    ]);

    const doneUsers = new Set(doneParts.map((p) => p.userId));
    for (const u of users) {
      if (doneUsers.has(u.id)) continue;
      const devices = await DeviceModel.findAll({ where: { userId: u.id, isActive: true } });
      if (!devices || devices.length === 0) continue;

      const dedupeKey = `survey_remind:${camp.id}:${milestone}:${u.id}`;
      const expiresAt = new Date(now.getTime() + 48 * 3600 * 1000);
      const [, created] = await OutboxModel.findOrCreate({
        where: { dedupeKey },
        defaults: {
          dedupeKey,
          userId: u.id,
          type: 'survey_reminder',
          title: milestone === '24h' ? '⏰ Sắp hết hạn khảo sát (còn < 24 giờ)' : '📋 Nhắc tham gia khảo sát chất lượng',
          body: `Đợt "${camp.title}" sắp đóng hạn. Vui lòng dành 1 phút hoàn thành đánh giá trên App!`,
          dataJson: { type: 'survey_reminder', campaignId: camp.id },
          scheduledAt: now,
          expiresAt,
          status: 'pending'
        }
      });
      if (created) queuedPushes += 1;
    }
  }

  return { campaignsChecked: activeCampaigns.length, queuedPushes };
}

module.exports = {
  getCampaignAnalytics,
  exportCampaignReportXlsx,
  sendSurveyDeadlineReminders
};
