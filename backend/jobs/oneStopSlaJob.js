const cron = require('node-cron');
const { Op } = require('sequelize');
const ServiceRequest = require('../models/ServiceRequest');
const ServiceCatalog = require('../models/ServiceCatalog');
const ServiceRequestLog = require('../models/ServiceRequestLog');
const { evaluateSlaStatus } = require('../utils/slaCalculator');
const {
  notifyNearDueWarning,
  notifyOverdueEscalation,
  sendWeeklyOneStopDigestEmail,
} = require('../services/oneStopNotificationService');
const { scanAndNotifyDeferredExams } = require('../services/deferredExamService');
const { scanAndNotifyRetakeClasses } = require('../services/retakeClassAlertService');
const { sendSurveyDeadlineReminders } = require('../services/surveyAnalyticsService');

const ACTIVE_REQUEST_STATUSES = [
  'submitted',
  'payment_review',
  'processing',
  'ready_for_pickup',
  'PENDING',
  'WAITING_PAYMENT_CONFIRM',
  'PAID',
  'PROCESSING',
  'APPROVED',
  'READY_FOR_PICKUP',
  'DELIVERING',
];

/**
 * Quét toàn bộ các hồ sơ Một cửa đang xử lý để:
 * 1. Gửi cảnh báo sắp hết hạn (còn <= 4 giờ làm việc)
 * 2. Tự động đánh dấu quá hạn (isOverdue = true), ghi Audit Log và bắn thông báo cho Cán bộ + Lãnh đạo + Sinh viên
 */
async function scanOneStopSla(now = new Date()) {
  const activeRequests = await ServiceRequest.findAll({
    where: {
      status: { [Op.in]: ACTIVE_REQUEST_STATUSES },
    },
  });

  if (activeRequests.length === 0) {
    return { scanned: 0, nearDueWarned: 0, overdueFlagged: 0 };
  }

  const serviceIds = [...new Set(activeRequests.map((r) => r.serviceId).filter(Boolean))];
  const services = await ServiceCatalog.findAll({
    where: { id: { [Op.in]: serviceIds } },
  });
  const serviceMap = new Map(services.map((s) => [s.id, s]));

  let nearDueWarned = 0;
  let overdueFlagged = 0;

  for (const reqItem of activeRequests) {
    const sla = evaluateSlaStatus(reqItem, now);
    const service = serviceMap.get(reqItem.serviceId);

    if (sla.state === 'overdue' && !reqItem.isOverdue) {
      reqItem.isOverdue = true;
      reqItem.overdueNotifiedAt = now;
      await reqItem.save();

      await ServiceRequestLog.create({
        requestId: reqItem.id,
        actorId: null,
        actorName: 'Hệ thống Giám sát SLA',
        actorRole: 'system',
        action: 'OVERDUE_FLAGGED',
        fromStatus: reqItem.status,
        toStatus: reqItem.status,
        note: 'Hồ sơ đã vượt quá thời hạn cam kết giải quyết (SLA). Yêu cầu cán bộ thụ lý nhập giải trình.',
      });

      await notifyOverdueEscalation(reqItem, service);
      overdueFlagged += 1;
    } else if (sla.state === 'near_due' && !reqItem.warningSentAt && !reqItem.isOverdue) {
      reqItem.warningSentAt = now;
      await reqItem.save();

      await notifyNearDueWarning(reqItem, service);
      nearDueWarned += 1;
    }
  }

  return {
    scanned: activeRequests.length,
    nearDueWarned,
    overdueFlagged,
  };
}

/**
 * Khởi động Cron Jobs cho phân hệ Một cửa:
 * - Mỗi 15 phút: Quét SLA các hồ sơ đang xử lý
 * - 17:00 Thứ Sáu hàng tuần: Gửi báo cáo tổng hợp Một cửa cho Ban Giám hiệu
 */
function initOneStopCronJobs() {
  console.log('⏰ [Cron] Khởi động Giám sát SLA Một cửa Số...');

  // Quét SLA mỗi 15 phút từ Thứ 2 -> Thứ 6
  cron.schedule(
    '*/15 7-18 * * 1-5',
    async () => {
      try {
        const res = await scanOneStopSla(new Date());
        if (res.nearDueWarned > 0 || res.overdueFlagged > 0) {
          console.log(
            `🔔 [OneStop SLA] Đã quét ${res.scanned} hồ sơ: Cảnh báo sắp hạn=${res.nearDueWarned}, Đánh dấu quá hạn=${res.overdueFlagged}`
          );
        }
      } catch (err) {
        console.error('❌ [OneStop SLA] Lỗi quét SLA:', err.message);
      }
    },
    {
      scheduled: true,
      timezone: 'Asia/Ho_Chi_Minh',
    }
  );

  // Quét sinh viên hoãn thi khớp đợt thi / môn tổ chức trong kỳ lúc 07:30 hàng ngày -> Push + Email nhắc sớm (trước kỳ thi 2-3 tuần)
  cron.schedule(
    '30 7 * * *',
    async () => {
      try {
        const res = await scanAndNotifyDeferredExams();
        if (res.pushesQueued > 0 || res.emailsSent > 0) {
          console.log(
            `📝 [DeferredExam Cron] Đã quét ${res.scannedStudents} SV: ${res.opportunitiesFound} cơ hội thi ghép, xếp hàng ${res.pushesQueued} Push, gửi ${res.emailsSent || 0} Email (bỏ qua ${res.suppressedSubmitted || 0} môn đã nộp đơn).`
          );
        }
      } catch (err) {
        console.error('❌ [DeferredExam Cron] Lỗi quét hoãn thi:', err.message);
      }
    },
    {
      scheduled: true,
      timezone: 'Asia/Ho_Chi_Minh',
    }
  );

  // Quét sinh viên nợ điểm F trùng lớp sắp mở trước đợt ĐKHP lúc 08:00 Thứ 2 & Thứ 5
  cron.schedule(
    '0 8 * * 1,4',
    async () => {
      try {
        const res = await scanAndNotifyRetakeClasses();
        if (res.pushesQueued > 0) {
          console.log(
            `📚 [RetakeClass Cron] Đã quét ${res.scannedStudents} SV: ${res.matchedStudents} SV có môn F mở lớp, xếp hàng ${res.pushesQueued} Push.`
          );
        }
      } catch (err) {
        console.error('❌ [RetakeClass Cron] Lỗi quét môn F mở lớp:', err.message);
      }
    },
    {
      scheduled: true,
      timezone: 'Asia/Ho_Chi_Minh',
    }
  );

  // Nhắc hạn khảo sát tự động (mốc còn 5 ngày & 24 giờ) lúc 08:30 hàng ngày
  cron.schedule(
    '30 8 * * *',
    async () => {
      try {
        const res = await sendSurveyDeadlineReminders();
        if (res.queuedPushes > 0) {
          console.log(`📋 [Survey Reminder Cron] Đã xếp hàng ${res.queuedPushes} thông báo nhắc hạn khảo sát.`);
        }
      } catch (err) {
        console.error('❌ [Survey Reminder Cron] Lỗi gửi nhắc hạn khảo sát:', err.message);
      }
    },
    {
      scheduled: true,
      timezone: 'Asia/Ho_Chi_Minh',
    }
  );

  // Báo cáo tuần lúc 17:00 Thứ Sáu
  cron.schedule(
    '0 17 * * 5',
    async () => {
      try {
        const result = await sendWeeklyOneStopDigestEmail();
        if (result.skipped) {
          console.log(`⏭️ [OneStop Digest] ${result.message}`);
        } else {
          console.log(
            '🏁 [OneStop Digest] Kết quả gửi báo cáo Một cửa tuần:',
            result.success ? 'THÀNH CÔNG' : result.message
          );
        }
      } catch (err) {
        console.error('❌ [OneStop Digest] Lỗi gửi báo cáo tuần:', err.message);
      }
    },
    {
      scheduled: true,
      timezone: 'Asia/Ho_Chi_Minh',
    }
  );
}

module.exports = {
  scanOneStopSla,
  initOneStopCronJobs,
};
