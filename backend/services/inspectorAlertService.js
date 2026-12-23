/**
 * Dịch vụ gửi cảnh báo tự động (Email trường @tuaf.edu.vn + Push Notification trên App)
 * cho Giảng viên ngay khi Thanh tra ghi nhận sự kiện lỗi giảng dạy.
 *
 * Quy tắc kích hoạt:
 * - GỬI CẢ Email trường + Push App khi:
 *   + absent (Bỏ giờ / Vắng mặt)
 *   + late (Đi muộn)
 *   + early_leave (Về sớm)
 *   + rescheduled với hasPermission === false (Tự ý đổi giờ không phép)
 * - KHÔNG GỬI khi:
 *   + on_time (Đúng giờ), pending (Chưa thanh tra), exempt (Được miễn), lms (Học LMS),
 *     rescheduled với hasPermission === true (Đổi giờ có phép), substitute (Dạy thay)
 */
const { Op } = require('sequelize');
const User = require('../models/User');
const DeviceToken = require('../models/DeviceToken');
const NotificationOutbox = require('../models/NotificationOutbox');
const configService = require('./configService');
const { createTransporter, escapeHtml } = require('./emailReportService');
const namvietConnector = require('./namvietConnector');
const tuafQueries = require('./tuafQueries');

const SCHOOL_EMAIL_DOMAIN = '@tuaf.edu.vn';

/**
 * Kiểm tra trạng thái thanh tra có thuộc nhóm LỖI cần gửi cảnh báo (Email + Push) hay không.
 * @param {{ status?: string, hasPermission?: boolean|null }} att
 * @returns {boolean}
 */
function shouldAlertLecturer(att = {}) {
  const status = String(att?.status || '').trim();
  if (status === 'absent' || status === 'late' || status === 'early_leave') {
    return true;
  }
  if (status === 'rescheduled' && att?.hasPermission === false) {
    return true;
  }
  return false;
}

/**
 * Kiểm tra email hợp lệ thuộc tên miền chính thức của trường (@tuaf.edu.vn).
 * @param {string} email
 * @returns {boolean}
 */
function isSchoolEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || !clean.endsWith(SCHOOL_EMAIL_DOMAIN)) return false;
  return /^[a-z0-9._%+-]+@tuaf\.edu\.vn$/.test(clean);
}

/**
 * Tạo chữ ký sự kiện lỗi để chống gửi trùng khi thanh tra chỉ mở cập nhật ghi chú nhỏ
 * mà không thay đổi loại lỗi / số phút vi phạm.
 */
function buildAlertSignature(att = {}) {
  const status = String(att?.status || '').trim();
  const perm = att?.hasPermission === false ? 'no_perm' : (att?.hasPermission === true ? 'perm' : 'na');
  const late = Number(att?.lateMinutes) || 0;
  const early = Number(att?.earlyMinutes) || 0;
  const date = String(att?.date || '').trim();
  return `${date}|${status}|${perm}|L${late}|E${early}`;
}

/**
 * Mô tả ngắn gọn loại lỗi để hiển thị trong Email và Push Notification
 */
function describeViolation(att = {}) {
  const status = String(att?.status || '').trim();
  if (status === 'absent') {
    return {
      code: 'absent',
      label: 'Vắng mặt / Bỏ tiết giảng dạy',
      shortLabel: 'Bỏ tiết / Vắng mặt',
      color: '#c62828'
    };
  }
  if (status === 'late') {
    const mins = Number(att?.lateMinutes) || 0;
    return {
      code: 'late',
      label: mins > 0 ? `Vào lớp muộn ${mins} phút` : 'Vào lớp muộn',
      shortLabel: mins > 0 ? `Đi muộn ${mins} phút` : 'Đi muộn',
      color: '#e65100'
    };
  }
  if (status === 'early_leave') {
    const mins = Number(att?.earlyMinutes) || 0;
    return {
      code: 'early_leave',
      label: mins > 0 ? `Kết thúc / Về sớm ${mins} phút` : 'Kết thúc / Về sớm',
      shortLabel: mins > 0 ? `Về sớm ${mins} phút` : 'Về sớm',
      color: '#f57c00'
    };
  }
  if (status === 'rescheduled' && att?.hasPermission === false) {
    return {
      code: 'rescheduled_unpermitted',
      label: 'Tự ý đổi giờ / chuyển buổi không có đề nghị được duyệt',
      shortLabel: 'Tự ý đổi giờ (không phép)',
      color: '#b91c1c'
    };
  }
  return {
    code: status || 'other',
    label: 'Ghi nhận thanh tra giảng dạy',
    shortLabel: 'Ghi nhận thanh tra',
    color: '#475569'
  };
}

/**
 * Dựng nội dung Push Notification ngắn gọn gửi tới App Giảng viên
 */
function buildLecturerViolationPush({ attendance, schedule }) {
  const desc = describeViolation(attendance);
  const courseName = schedule?.courseName || 'Học phần';
  const room = schedule?.room ? ` - Phòng ${schedule.room}` : '';
  const period = schedule?.periodText ? ` (Tiết ${schedule.periodText})` : '';
  const dateStr = attendance?.date || '';
  return {
    title: `⚠️ Thông báo Thanh tra: ${desc.shortLabel}`,
    body: `Ngày ${dateStr}${period}: ${courseName}${room}. Vui lòng mở ứng dụng để xem chi tiết hoặc gửi giải trình.`,
    data: {
      type: 'inspector_violation',
      attendanceId: attendance?.id || null,
      scheduleId: schedule?.id || attendance?.scheduleId || null,
      date: dateStr,
      status: attendance?.status || ''
    }
  };
}

/**
 * Dựng nội dung Email HTML thông báo lỗi thanh tra gửi qua email trường cho Giảng viên.
 * Mọi trường dữ liệu động đều được escapeHtml() để chống XSS/HTML Injection.
 */
function buildLecturerViolationEmailHtml({ attendance, schedule, lecturerName, inspectorName }) {
  const desc = describeViolation(attendance);
  const dateDisplay = String(attendance?.date || '').split('-').reverse().join('/');
  const periodStr = schedule?.periodText ? `Tiết ${schedule.periodText}` : '—';
  const timeRange = `${attendance?.scheduledStart || ''} - ${attendance?.scheduledEnd || ''}`.trim();
  const noteStr = attendance?.note || attendance?.rescheduledReason || 'Không có ghi chú bổ sung';

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; margin: 0; padding: 20px; background: #f4f6f8; color: #1e293b; }
    .card { max-width: 620px; margin: 0 auto; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.08); border: 1px solid #e2e8f0; }
    .header { background: linear-gradient(135deg, #991b1b, #b91c1c); color: #fff; padding: 22px 24px; text-align: center; }
    .header h2 { margin: 0; font-size: 18px; text-transform: uppercase; letter-spacing: 0.4px; }
    .header p { margin: 6px 0 0; font-size: 13px; opacity: 0.92; }
    .body { padding: 24px; font-size: 14px; line-height: 1.65; }
    .badge { display: inline-block; padding: 6px 14px; border-radius: 999px; color: #fff; font-weight: 700; font-size: 13px; background: ${escapeHtml(desc.color)}; margin-bottom: 14px; }
    .info-table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13.5px; }
    .info-table td { padding: 9px 10px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    .info-table td.lbl { width: 165px; color: #64748b; font-weight: 600; }
    .info-table td.val { color: #0f172a; font-weight: 600; }
    .hint { background: #f8fafc; border-left: 4px solid #166534; padding: 12px 14px; border-radius: 6px; font-size: 13px; color: #334155; margin-top: 16px; }
    .footer { background: #f1f5f9; padding: 14px 20px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h2>Trường Đại học Nông Lâm Thái Nguyên</h2>
      <p>THÔNG BÁO GHI NHẬN THANH TRA GIẢNG DẠY</p>
    </div>
    <div class="body">
      <p>Kính gửi Thầy/Cô <strong>${escapeHtml(lecturerName || schedule?.teacherName || 'Giảng viên')}</strong>,</p>
      <p>Bộ phận Thanh tra Đào tạo vừa ghi nhận sự kiện trong quá trình kiểm tra nề nếp giảng dạy đối với buổi học của Thầy/Cô:</p>
      <div class="badge">⚠️ ${escapeHtml(desc.label)}</div>
      <table class="info-table">
        <tr><td class="lbl">Ngày kiểm tra:</td><td class="val">${escapeHtml(dateDisplay)}</td></tr>
        <tr><td class="lbl">Học phần:</td><td class="val">${escapeHtml(schedule?.courseName || 'Học phần')}</td></tr>
        <tr><td class="lbl">Lớp học phần:</td><td class="val">${escapeHtml(schedule?.classCode || '—')}</td></tr>
        <tr><td class="lbl">Phòng học:</td><td class="val">${escapeHtml(schedule?.room || 'Chưa rõ')}</td></tr>
        <tr><td class="lbl">Khung giờ / Tiết:</td><td class="val">${escapeHtml(periodStr)}${timeRange ? ` (${escapeHtml(timeRange)})` : ''}</td></tr>
        <tr><td class="lbl">Nội dung ghi nhận:</td><td class="val" style="color:${escapeHtml(desc.color)};">${escapeHtml(desc.label)}</td></tr>
        <tr><td class="lbl">Ghi chú thanh tra:</td><td class="val">${escapeHtml(noteStr)}</td></tr>
        <tr><td class="lbl">Cán bộ kiểm tra:</td><td class="val">${escapeHtml(inspectorName || 'Thanh tra Đào tạo')}</td></tr>
      </table>
      <div class="hint">
        Nếu có lý do chính đáng hoặc cần trao đổi/giải trình về sự kiện trên, Thầy/Cô vui lòng mở ứng dụng <strong>TUAF Scheduler</strong> (mục <em>Tiện ích → Nhật ký Thanh tra</em>) để xem chi tiết và gửi phản hồi tới Phòng Thanh tra &amp; ĐBCL.
      </div>
    </div>
    <div class="footer">
      Email tự động từ Hệ thống Thanh tra Giảng dạy TUAF • Vui lòng không trả lời trực tiếp thư này.
    </div>
  </div>
</body>
</html>`;
}

/**
 * Tra cứu đồng thời Email trường (@tuaf.edu.vn) và tài khoản App (User.id) của Giảng viên
 */
async function resolveLecturerTargets({ schedule, attendance, deps = {} }) {
  const getPoolFn = deps.getPool || namvietConnector.getPool;
  const getContactFn = deps.getLecturerContactByIdCb || tuafQueries.getLecturerContactByIdCb;
  const UserModel = deps.User || User;

  let contact = null;
  try {
    const pool = await getPoolFn();
    contact = await getContactFn(
      pool,
      attendance?.lecturerId || schedule?.userId,
      schedule?.idLopTc || null
    );
  } catch (err) {
    console.warn('⚠️ [InspectorAlert] Không thể tra cứu HR_LYLICH từ SQL Server:', err.message);
  }

  // Tìm tài khoản User trên App (PostgreSQL) theo nhiều khóa: id, tuafStudentId (ID_cb), username (Ma_cb)
  const userWhereOr = [];
  const candidateId = attendance?.lecturerId || schedule?.userId;
  if (candidateId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(candidateId)) && candidateId !== '00000000-0000-0000-0000-000000000000') {
    userWhereOr.push({ id: candidateId });
    userWhereOr.push({ tuafStudentId: { [Op.iLike]: String(candidateId) } });
  }
  if (contact?.idCb) {
    userWhereOr.push({ tuafStudentId: { [Op.iLike]: contact.idCb } });
  }
  if (contact?.maCb) {
    userWhereOr.push({ username: { [Op.iLike]: contact.maCb } });
  }

  let appUser = null;
  if (userWhereOr.length > 0 && UserModel?.findOne) {
    try {
      appUser = await UserModel.findOne({
        where: {
          role: { [Op.in]: ['lecturer', 'inspector'] },
          [Op.or]: userWhereOr
        }
      });
    } catch (uErr) {
      console.warn('⚠️ [InspectorAlert] Lỗi tra cứu tài khoản App của giảng viên:', uErr.message);
    }
  }

  const rawEmail = contact?.email || '';
  const schoolEmail = isSchoolEmail(rawEmail) ? rawEmail.trim() : null;

  return {
    lecturerName: contact?.fullName || appUser?.fullName || schedule?.teacherName || 'Giảng viên',
    schoolEmail,
    rawEmail,
    appUser
  };
}

/**
 * Điều phối gửi CẢ Email trường (@tuaf.edu.vn) LẪN Push Notification khi Thanh tra ghi lỗi.
 * Thiết kế hỗ trợ dependency injection (deps) để unit test 100% không cần chạm mạng/SMTP thật.
 */
async function dispatchInspectorViolationAlert({
  attendance,
  schedule,
  inspectorName = 'Thanh tra viên',
  force = false,
  deps = {}
} = {}) {
  const result = {
    triggered: false,
    skippedReason: null,
    emailStatus: 'skipped',
    pushStatus: 'skipped',
    schoolEmail: null,
    appUserId: null
  };

  if (!attendance || !shouldAlertLecturer(attendance)) {
    result.skippedReason = 'not_violation_status';
    return result;
  }

  const signature = buildAlertSignature(attendance);
  if (!force && attendance.alertLastSignature && attendance.alertLastSignature === signature) {
    result.skippedReason = 'already_sent_same_signature';
    return result;
  }

  result.triggered = true;

  const targets = deps.resolveLecturerTargets
    ? await deps.resolveLecturerTargets({ schedule, attendance })
    : await resolveLecturerTargets({ schedule, attendance, deps });

  result.schoolEmail = targets.schoolEmail;
  result.appUserId = targets.appUser?.id || null;

  // 1. GỬI EMAIL TRƯỜNG (@tuaf.edu.vn)
  if (!targets.schoolEmail) {
    result.emailStatus = 'no_school_email';
    console.warn(
      `⚠️ [InspectorAlert] GV "${targets.lecturerName}" chưa có email @tuaf.edu.vn trong HR_LYLICH (raw="${targets.rawEmail || ''}"). Bỏ qua gửi email.`
    );
  } else {
    try {
      const createTransporterFn = deps.createTransporter || createTransporter;
      const transporter = createTransporterFn();
      if (!transporter) {
        result.emailStatus = 'failed';
      } else {
        const senderUser =
          (deps.getConfig ? deps.getConfig('SMTP_USER') : configService.get('SMTP_USER')) ||
          process.env.SMTP_USER;
        const fromName =
          (deps.getConfig ? deps.getConfig('SMTP_FROM_NAME') : configService.get('SMTP_FROM_NAME')) ||
          'Thanh Tra Đào Tạo TUAF';

        const desc = describeViolation(attendance);
        const subject = `[TUAF Thanh Tra] Thông báo ${desc.shortLabel} - ${schedule?.courseName || 'Học phần'} (${attendance.date})`;
        const html = buildLecturerViolationEmailHtml({
          attendance,
          schedule,
          lecturerName: targets.lecturerName,
          inspectorName
        });

        await transporter.sendMail({
          from: `"${fromName}" <${senderUser}>`,
          to: targets.schoolEmail,
          subject,
          html
        });
        result.emailStatus = 'sent';
        console.log(`📧 [InspectorAlert] Đã gửi email lỗi thanh tra tới ${targets.schoolEmail} (${signature})`);
      }
    } catch (mailErr) {
      result.emailStatus = 'failed';
      console.error('❌ [InspectorAlert] Lỗi gửi email cho giảng viên:', mailErr.message);
    }
  }

  // 2. GỬI PUSH NOTIFICATION TRÊN APP GIẢNG VIÊN
  if (!targets.appUser?.id) {
    result.pushStatus = 'no_device';
  } else {
    try {
      const DeviceTokenModel = deps.DeviceToken || DeviceToken;
      const OutboxModel = deps.NotificationOutbox || NotificationOutbox;

      const devices = await DeviceTokenModel.findAll({
        where: { userId: targets.appUser.id, isActive: true }
      });

      if (!devices || devices.length === 0) {
        result.pushStatus = 'no_device';
      } else {
        const pushPayload = buildLecturerViolationPush({ attendance, schedule });
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 2 * 24 * 3600 * 1000);
        const dedupeKey = `inspector_alert:${attendance.id || schedule?.id || 'att'}:${signature}`;

        await OutboxModel.findOrCreate({
          where: { dedupeKey },
          defaults: {
            dedupeKey,
            userId: targets.appUser.id,
            kind: 'announcement',
            silent: false,
            title: pushPayload.title,
            body: pushPayload.body,
            data: JSON.stringify(pushPayload.data),
            targetTokens: JSON.stringify(devices.map((d) => d.token)),
            status: 'pending',
            attempts: 0,
            notBefore: now,
            expiresAt
          }
        });
        result.pushStatus = 'queued';
        console.log(`🔔 [InspectorAlert] Đã xếp hàng Push lỗi thanh tra cho GV userId=${targets.appUser.id} (${devices.length} thiết bị)`);
      }
    } catch (pushErr) {
      result.pushStatus = 'failed';
      console.error('❌ [InspectorAlert] Lỗi xếp hàng Push cho giảng viên:', pushErr.message);
    }
  }

  // 3. Lưu lại vết gửi cảnh báo vào bản ghi Attendance (nếu là Sequelize instance)
  if (typeof attendance.save === 'function') {
    try {
      attendance.alertSentAt = new Date();
      attendance.alertLastSignature = signature;
      attendance.alertEmailStatus = result.emailStatus;
      attendance.alertPushStatus = result.pushStatus;
      await attendance.save();
    } catch (saveErr) {
      console.warn('⚠️ [InspectorAlert] Không thể lưu log cảnh báo vào Attendance:', saveErr.message);
    }
  }

  return result;
}

module.exports = {
  SCHOOL_EMAIL_DOMAIN,
  shouldAlertLecturer,
  isSchoolEmail,
  buildAlertSignature,
  describeViolation,
  buildLecturerViolationPush,
  buildLecturerViolationEmailHtml,
  resolveLecturerTargets,
  dispatchInspectorViolationAlert
};
