const express = require('express');
const { Op } = require('sequelize');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const ServiceCatalog = require('../models/ServiceCatalog');
const ServiceRequest = require('../models/ServiceRequest');
const ServiceRequestLog = require('../models/ServiceRequestLog');
const UserSignature = require('../models/UserSignature');
const FacultyLeader = require('../models/FacultyLeader');
const authMiddleware = require('../middleware/auth');
const { adminLocalGuard } = require('../middleware/adminAuth');
const { calculateBusinessDeadline, evaluateSlaStatus } = require('../utils/slaCalculator');
const {
  formatRequestCode,
  generateVerifyQrCode,
  generatePickupQrCode,
  buildVietQrPaymentInfo,
  saveBase64Upload,
} = require('../utils/oneStopHelpers');
const {
  normalizeApprovalFlow,
  computeInitialStatusAfterStudentSubmit,
  computeNextStatusAfterGvcnSign,
  computeNextStatusAfterFacultySign,
  computeSignatureHash,
  isFacultyLeaderAuthorizedForFaculty,
} = require('../utils/oneStopApprovalFlow');
const {
  generateSimpleCertificatePdf,
  saveSignedApplicationForm,
} = require('../services/oneStopPdfService');
const {
  enqueueUserPush,
  notifyApprovalStepPending,
  notifyNewRequest,
  notifyReceiptUploaded,
  notifyStudentStatusUpdate,
  notifyOverdueExplanationSubmitted,
  sendWeeklyOneStopDigestEmail,
} = require('../services/oneStopNotificationService');
const {
  getStudentDeferredExamOpportunities,
  getStudentExamOneStopContext,
  scanAndNotifyDeferredExams,
  validateExamOneStopSubmission,
} = require('../services/deferredExamService');
const { scanOneStopSla } = require('../jobs/oneStopSlaJob');
const tuafQueries = require('../services/tuafQueries');
const { getPool } = require('../services/namvietConnector');
const { createLecturerAccess } = require('../middleware/requireHomeroom');

const { requireHomeroomOf } = createLecturerAccess({ getPool, tuafQueries });

const router = express.Router();
const adminRouter = express.Router();

/**
 * Tách danh sách mã tài khoản cán bộ được phân công trên thủ tục (VD: "cthssv01, xuanhoatrieu")
 */
function parseAssigneeUsernames(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Kiểm tra một tài khoản User có phải là Chuyên viên được phân công phụ trách thủ tục `service` hay không
 */
function isStaffAssignedToService(user, service) {
  if (!user || !service) return false;
  if (user.role === 'admin') return true;
  if (service.assigneeUserId && String(service.assigneeUserId) === String(user.id)) {
    return true;
  }
  const assignedList = parseAssigneeUsernames(service.assigneeUsername);
  const uname = String(user.username || '').trim().toLowerCase();
  if (uname && assignedList.includes(uname)) {
    return true;
  }
  const uemail = String(user.email || '').trim().toLowerCase();
  if (uemail) {
    if (assignedList.includes(uemail)) return true;
    const assignedEmailList = parseAssigneeUsernames(service.assigneeEmail);
    if (assignedEmailList.includes(uemail)) return true;
  }
  return false;
}

/**
 * Middleware: Cho phép xác thực JWT tùy chọn (dùng cho endpoint vừa hỗ trợ SV đăng nhập vừa hỗ trợ Cựu SV)
 */
async function optionalAuth(req, _res, next) {
  try {
    const authHeader = req.header('Authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.replace('Bearer ', '');
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findByPk(decoded.id);
      if (user) {
        req.user = user;
      }
    }
  } catch (_e) {
    // Bỏ qua nếu token không hợp lệ ở route tùy chọn
  }
  next();
}

/**
 * Middleware: Cho phép Cán bộ xử lý (Giảng viên / Chuyên viên / Thanh tra có JWT hợp lệ HOẶC Admin có x-admin-key)
 */
async function staffOrAdminGuard(req, res, next) {
  const secretKey = process.env.ADMIN_SECRET_KEY || 'tuafadmin2026';
  const providedKey = req.query.key || req.headers['x-admin-key'];
  if (providedKey && String(providedKey).trim() === secretKey) {
    req.isAdminPortal = true;
    req.staffActor = {
      id: null,
      fullName: req.headers['x-actor-name']
        ? String(req.headers['x-actor-name']).slice(0, 120)
        : 'Quản trị viên Một cửa',
      role: 'admin',
    };
    return next();
  }

  // Kiểm tra JWT
  try {
    const authHeader = req.header('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Yêu cầu đăng nhập tài khoản Cán bộ hoặc xác thực Quản trị viên!',
      });
    }
    const token = authHeader.replace('Bearer ', '');
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findByPk(decoded.id);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Tài khoản không tồn tại hoặc phiên đăng nhập đã hết hạn!',
      });
    }

    if (!['lecturer', 'inspector', 'admin'].includes(user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Chỉ Cán bộ / Chuyên viên / Quản trị viên mới có quyền xử lý hồ sơ Một cửa!',
      });
    }

    req.user = user;
    req.staffActor = {
      id: user.id,
      fullName: user.fullName || user.username,
      role: user.role === 'admin' ? 'admin' : 'staff',
    };

    if (user.role === 'admin') {
      req.staffAllowedServiceIds = null; // Admin có toàn quyền trên mọi thủ tục
      return next();
    }

    // Kiểm tra danh sách thủ tục mà Cán bộ / Chuyên viên này được Admin gán phụ trách
    const allServices = await ServiceCatalog.findAll();
    const allowedServiceIds = allServices
      .filter((srv) => isStaffAssignedToService(user, srv))
      .map((srv) => srv.id);

    const directAssignedCount = await ServiceRequest.count({
      where: { assignedTo: user.id },
    });

    if (allowedServiceIds.length === 0 && directAssignedCount === 0) {
      return res.status(403).json({
        success: false,
        code: 'NOT_ASSIGNED_ONESTOP_STAFF',
        message:
          'Tài khoản của bạn chưa được phân công phụ trách thủ tục Một cửa nào. Vui lòng liên hệ Quản trị viên để được gán quyền thụ lý!',
      });
    }

    req.staffAllowedServiceIds = allowedServiceIds;
    return next();
  } catch (_err) {
    return res.status(401).json({
      success: false,
      message: 'Token xác thực không hợp lệ hoặc đã hết hạn!',
    });
  }
}

/**
 * Helper: Làm giàu thông tin SLA & VietQR cho đối tượng ServiceRequest trả về client
 */
function enrichRequestPayload(requestInstance, serviceInstance = null) {
  if (!requestInstance) return null;
  const plain =
    typeof requestInstance.toJSON === 'function' ? requestInstance.toJSON() : { ...requestInstance };
  const service =
    serviceInstance ||
    plain.service ||
    null;

  const slaStatus = evaluateSlaStatus(plain);
  let paymentInfo = null;
  if (Number(plain.feeAmount || 0) > 0 && plain.paymentStatus !== 'not_required') {
    paymentInfo = buildVietQrPaymentInfo({
      requestCode: plain.requestCode,
      studentUsername: plain.studentUsername || plain.nationalId || 'SV',
      feeAmount: plain.feeAmount,
      bankAccountInfo: service?.bankAccountInfo || null,
    });
  }

  return {
    ...plain,
    pickupLocation: plain.trayLocation || service?.pickupLocation || '',
    slaStatus,
    paymentInfo,
  };
}

/**
 * Helper: Tra cứu Số điện thoại & Email của sinh viên đang theo học từ CSDL TUAF (STU_HoSoSinhVien)
 * kèm fallback từ hồ sơ Một cửa gần nhất của sinh viên trong PostgreSQL
 */
function formatStudentDob(val) {
  if (!val) return '';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function buildDefaultSchoolEmail(maSv) {
  const code = String(maSv || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!code || !/^[a-z0-9._-]+$/.test(code)) return '';
  return `${code}@tuaf.edu.vn`;
}

function sanitizeSelectedExams(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .slice(0, 20)
    .filter((item) => item && typeof item === 'object' && (item.courseName || item.courseCode))
    .map((item) => ({
      idMon: item.idMon != null ? Number(item.idMon) || item.idMon : null,
      courseCode: String(item.courseCode || '').trim().slice(0, 50),
      courseName: String(item.courseName || '').trim().slice(0, 200),
      idDotThi: item.idDotThi != null ? Number(item.idDotThi) || item.idDotThi : null,
      examBatchCode: String(item.examBatchCode || '').trim().slice(0, 50),
      examBatchName: String(item.examBatchName || '').trim().slice(0, 250),
      idThi: item.idThi != null ? Number(item.idThi) || item.idThi : null,
      examDate: String(item.examDate || '').trim().slice(0, 40),
      examStartDate: String(item.examStartDate || item.startDate || '').trim().slice(0, 40),
      examEndDate: String(item.examEndDate || item.endDate || '').trim().slice(0, 40),
      examPeriodStartDate: String(item.examPeriodStartDate || '').trim().slice(0, 40),
      registrationDeadlineDate: String(item.registrationDeadlineDate || item.recommendedDeadlineDate || '').trim().slice(0, 40),
      examPeriod: String(item.examPeriod || '').trim().slice(0, 80),
      examRoom: String(item.examRoom || '').trim().slice(0, 80),
      sbd: String(item.sbd || '').trim().slice(0, 40),
      examClassName: String(item.examClassName || '').trim().slice(0, 200),
      deferredTerm: String(item.deferredTerm || '').trim().slice(0, 100),
      deferredReason: String(item.deferredReason || '').trim().slice(0, 300),
    }));
}

async function resolveStudentContactFromDb(user) {
  const empty = {
    fullName: String(user?.fullName || user?.name || '').trim(),
    studentCode: String(user?.username || '').trim(),
    phone: String(user?.phone || '').trim(),
    email: String(user?.email || '').trim(),
    schoolEmail: '',
    personalEmail: '',
    className: String(user?.className || '').trim(),
    dob: '',
    gender: '',
    idCard: '',
    cohort: null,
    educationSystem: '',
    heId: null,
    majorName: '',
    specializationName: '',
    facultyName: String(user?.department || '').trim(),
  };
  if (!user) return empty;

  const profile = { ...empty };
  const username = profile.studentCode;

  if (username) {
    try {
      const pool = await getPool().catch(() => null);
      if (pool) {
        const sql = require('mssql');
        const querySql = `
          SELECT TOP 1
            sv.ID_sv,
            sv.Ma_sv,
            sv.Ho_ten,
            sv.Ngay_sinh,
            sv.ID_gioi_tinh,
            sv.CMND,
            sv.Dienthoai_canhan,
            sv.Dienthoai_canhan2,
            sv.Dien_thoai_NR,
            sv.Email,
            sv.EmailTruong,
            sv.Ma_lop,
            l.Ten_lop,
            l.Khoa_hoc,
            l.ID_he,
            h.Ten_he,
            cn.Chuyen_nganh,
            n.Ten_nganh,
            k.Ten_khoa
          FROM STU_HoSoSinhVien sv
          OUTER APPLY (
            SELECT TOP 1 ds.ID_lop
            FROM STU_DanhSach ds
            WHERE ds.ID_sv = sv.ID_sv
            ORDER BY CASE WHEN ISNULL(ds.Trang_thai, 0) = 0 THEN 0 ELSE 1 END, ds.ID_lop DESC
          ) dsl
          LEFT JOIN STU_Lop l ON dsl.ID_lop = l.ID_lop
          LEFT JOIN dmHe h ON l.ID_he = h.ID_he
          LEFT JOIN dmChuyenNganh cn ON l.ID_chuyen_nganh = cn.ID_chuyen_nganh
          LEFT JOIN dmNganh n ON cn.ID_nganh = n.ID_nganh
          LEFT JOIN dmKhoa k ON l.ID_khoa = k.ID_khoa
        `;
        let row = null;
        if (user.tuafStudentId) {
          const req = pool.request();
          req.input('idSv', sql.UniqueIdentifier, user.tuafStudentId);
          const r = await req.query(`${querySql} WHERE sv.ID_sv = @idSv`);
          row = r.recordset?.[0] || null;
        }
        if (!row) {
          const req2 = pool.request();
          req2.input('maSv', sql.NVarChar(50), username);
          const r2 = await req2.query(`${querySql} WHERE UPPER(sv.Ma_sv) = UPPER(@maSv)`);
          row = r2.recordset?.[0] || null;
        }
        if (row) {
          if (row.Ho_ten) profile.fullName = String(row.Ho_ten).trim();
          if (row.Ma_sv) profile.studentCode = String(row.Ma_sv).trim();
          const dbPhone = String(
            row.Dienthoai_canhan || row.Dienthoai_canhan2 || row.Dien_thoai_NR || ''
          ).trim();
          if (dbPhone) profile.phone = dbPhone;
          const dbSchoolEmail = String(row.EmailTruong || '').trim();
          const dbPersonalEmail = String(row.Email || '').trim();
          profile.schoolEmail =
            dbSchoolEmail ||
            (dbPersonalEmail.toLowerCase().endsWith('@tuaf.edu.vn') ? dbPersonalEmail : '') ||
            buildDefaultSchoolEmail(profile.studentCode);
          profile.personalEmail =
            dbPersonalEmail && dbPersonalEmail.toLowerCase() !== profile.schoolEmail.toLowerCase()
              ? dbPersonalEmail
              : '';
          // Ưu tiên email trường cho sinh viên (dùng LMS & nhận thông báo chính thức)
          profile.email = profile.schoolEmail || dbPersonalEmail || profile.email;

          const dbClass = String(row.Ten_lop || row.Ma_lop || '').trim();
          if (dbClass) profile.className = dbClass;
          if (row.Ngay_sinh) profile.dob = formatStudentDob(row.Ngay_sinh);
          if (row.ID_gioi_tinh != null) {
            profile.gender = Number(row.ID_gioi_tinh) === 1 ? 'Nữ' : 'Nam';
          }
          if (row.CMND) profile.idCard = String(row.CMND).trim();
          if (row.Khoa_hoc != null) profile.cohort = Number(row.Khoa_hoc) || null;
          if (row.ID_he != null) profile.heId = Number(row.ID_he);
          if (row.Ten_he) profile.educationSystem = String(row.Ten_he).trim();
          if (row.Ten_nganh) profile.majorName = String(row.Ten_nganh).trim();
          if (row.Chuyen_nganh) profile.specializationName = String(row.Chuyen_nganh).trim();
          if (row.Ten_khoa) profile.facultyName = String(row.Ten_khoa).trim();
        }
      }
    } catch (_err) {
      // Bỏ qua lỗi kết nối SQL Server, chuyển sang fallback PostgreSQL
    }
  }

  if (!profile.schoolEmail && user.role === 'student' && profile.studentCode) {
    profile.schoolEmail = buildDefaultSchoolEmail(profile.studentCode);
  }
  if (!profile.email && profile.schoolEmail) {
    profile.email = profile.schoolEmail;
  }

  // Fallback SĐT / Lớp từ hồ sơ Một cửa gần nhất của sinh viên trong PostgreSQL
  if ((!profile.phone || !profile.email || !profile.className) && (user.id || username)) {
    try {
      const latestReq = await ServiceRequest.findOne({
        where: {
          [Op.or]: [
            ...(user.id ? [{ studentUserId: user.id }] : []),
            ...(username ? [{ studentUsername: username }] : []),
          ],
        },
        order: [['createdAt', 'DESC']],
      });
      if (latestReq) {
        if (!profile.phone && latestReq.studentPhone) profile.phone = String(latestReq.studentPhone).trim();
        if (!profile.email && latestReq.studentEmail) profile.email = String(latestReq.studentEmail).trim();
        if (!profile.className && latestReq.studentClass) profile.className = String(latestReq.studentClass).trim();
        if (!profile.facultyName && latestReq.studentFaculty) profile.facultyName = String(latestReq.studentFaculty).trim();
      }
    } catch (_err) {
      // Ignore
    }
  }

  return profile;
}

/**
 * Helper: Kiểm tra quyền sở hữu hồ sơ của Sinh viên hoặc Cựu sinh viên
 */
function canAccessStudentRequest(req, requestRow) {
  if (!requestRow) return false;
  if (req.user) {
    if (
      (requestRow.studentUserId && String(requestRow.studentUserId) === String(req.user.id)) ||
      (requestRow.studentUsername &&
        String(requestRow.studentUsername).toLowerCase() ===
          String(req.user.username || '').toLowerCase())
    ) {
      return true;
    }
    if (['lecturer', 'inspector', 'admin'].includes(req.user.role)) {
      return true;
    }
  }

  // Cho phép tra cứu công khai đối với Cựu SV hoặc khi cung cấp đúng mã định danh
  const identifier = String(
    req.query.identifier || req.body?.identifier || req.headers['x-student-identifier'] || ''
  ).trim();
  if (identifier) {
    const lowerId = identifier.toLowerCase();
    if (
      (requestRow.studentUsername && requestRow.studentUsername.toLowerCase() === lowerId) ||
      (requestRow.nationalId && requestRow.nationalId.toLowerCase() === lowerId) ||
      (requestRow.studentPhone && requestRow.studentPhone.toLowerCase() === lowerId)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Helper: Sinh mã hồ sơ kế tiếp trong năm hiện tại (VD: MC-2026-0001)
 */
async function generateNextRequestCode() {
  const year = new Date().getFullYear();
  const prefix = `MC-${year}-`;
  const latest = await ServiceRequest.findOne({
    where: {
      requestCode: { [Op.like]: `${prefix}%` },
    },
    order: [['id', 'DESC']],
  });

  let nextSeq = 1;
  if (latest && latest.requestCode) {
    const parts = String(latest.requestCode).split('-');
    const lastNum = parseInt(parts[2], 10);
    if (!Number.isNaN(lastNum)) {
      nextSeq = lastNum + 1;
    }
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = formatRequestCode(year, nextSeq + attempt);
    const exists = await ServiceRequest.findOne({ where: { requestCode: candidate } });
    if (!exists) return candidate;
  }
  return `MC-${year}-${Date.now().toString().slice(-5)}`;
}

// ============================================================================
// 1. PUBLIC & STUDENT ENDPOINTS (/api/services/*)
// ============================================================================

function normalizeDeliveryKey(opt) {
  if (opt === 'digital') return 'digital_pdf';
  if (opt === 'physical_pickup') return 'office_pickup';
  return opt;
}

function isAttachmentRequired(val) {
  return val === true || val === 'true' || val === 'required';
}

function normalizeServicePayload(srvInstance) {
  if (!srvInstance) return null;
  const plain =
    typeof srvInstance.toJSON === 'function' ? srvInstance.toJSON() : { ...srvInstance };
  plain.pickupLocation = String(plain.pickupLocation || '').trim();
  if (Array.isArray(plain.deliveryOptions)) {
    plain.deliveryOptions = plain.deliveryOptions.map(normalizeDeliveryKey);
  }
  if (Array.isArray(plain.formSchema)) {
    plain.formSchema = plain.formSchema
      .filter((f) => {
        const fKey = f?.name || f?.key;
        return fKey !== 'graduationYear';
      })
      .map((f) =>
        f && typeof f === 'object'
          ? { ...f, name: f.name || f.key, key: f.key || f.name }
          : f
      );
  }
  return plain;
}

/**
 * GET /api/services
 * Lấy danh sách thủ tục đang mở (có thể lọc ?alumni=true hoặc ?department=...)
 * Nếu sinh viên đã đăng nhập, trả kèm studentContact (phone, email, className) từ CSDL TUAF
 */
router.get('/', optionalAuth, async (req, res) => {
  try {
    const where = { isActive: true };
    if (req.query.alumni === 'true' || req.query.alumni === '1') {
      where.allowAlumni = true;
    }
    if (req.query.department) {
      where.department = String(req.query.department).trim();
    }

    const services = await ServiceCatalog.findAll({
      where,
      order: [
        ['displayOrder', 'ASC'],
        ['id', 'ASC'],
      ],
    });

    const studentContact = req.user ? await resolveStudentContactFromDb(req.user) : null;

    res.json({
      success: true,
      data: services.map(normalizeServicePayload),
      ...(studentContact ? { studentContact, studentProfile: studentContact } : {}),
    });
  } catch (error) {
    console.error('❌ [OneStop] GET /api/services error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Lỗi tải danh sách thủ tục hành chính Một cửa!',
    });
  }
});

/**
 * GET /api/services/public/track
 * Cổng Cựu sinh viên / Công khai tra cứu tiến độ bằng Mã hồ sơ + Mã SV/CCCD/SĐT
 */
router.get('/public/track', async (req, res) => {
  try {
    const requestCode = String(req.query.requestCode || '')
      .trim()
      .toUpperCase();
    const identifier = String(req.query.identifier || '').trim();

    if (!requestCode || !identifier) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập đầy đủ Mã hồ sơ (VD: MC-2026-0001) và Mã SV / CCCD / SĐT!',
      });
    }

    const requestRow = await ServiceRequest.findOne({
      where: { requestCode },
      include: [
        { model: ServiceCatalog, as: 'service' },
        {
          model: ServiceRequestLog,
          as: 'logs',
          separate: true,
          order: [['createdAt', 'ASC']],
        },
      ],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ với mã đã nhập!',
      });
    }

    if (!canAccessStudentRequest(req, requestRow)) {
      return res.status(403).json({
        success: false,
        message: 'Thông tin Mã SV / CCCD / Số điện thoại không khớp với hồ sơ này!',
      });
    }

    return res.json({
      success: true,
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] GET /public/track error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi tra cứu hồ sơ Một cửa!',
    });
  }
});

/**
 * GET /api/services/verify/:code
 * API JSON xác thực mã QR văn bản điện tử
 */
router.get('/verify/:code', async (req, res) => {
  try {
    const verifyQrCode = String(req.params.code || '').trim();
    if (!verifyQrCode) {
      return res.status(400).json({
        success: false,
        message: 'Mã xác thực không hợp lệ!',
      });
    }

    const requestRow = await ServiceRequest.findOne({
      where: { verifyQrCode },
      include: [{ model: ServiceCatalog, as: 'service' }],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        verified: false,
        message: 'Không tìm thấy văn bản ứng với mã QR này!',
      });
    }

    return res.json({
      success: true,
      verified: true,
      data: {
        requestCode: requestRow.requestCode,
        verifyQrCode: requestRow.verifyQrCode,
        serviceName: requestRow.serviceName,
        department: requestRow.assignedDepartment,
        studentFullName: requestRow.studentFullName,
        studentUsername: requestRow.studentUsername,
        studentClass: requestRow.studentClass,
        status: requestRow.status,
        completedAt: requestRow.completedAt,
        resultPdfUrl: requestRow.resultPdfUrl,
      },
    });
  } catch (error) {
    console.error('❌ [OneStop] GET /verify/:code error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi xác thực văn bản điện tử!',
    });
  }
});

/**
 * POST /api/services/requests
 * Tạo yêu cầu thủ tục mới (Dành cho Sinh viên đã đăng nhập hoặc Cựu sinh viên qua cổng /onegate)
 */
router.post('/requests', optionalAuth, async (req, res) => {
  try {
    // Chế tài khảo sát (nếu có đợt khảo sát SV đang bật lock_onestop)
    if (req.user && req.user.role === 'student') {
      const { checkUserEnforcementGate } = require('../services/surveyService');
      const poolForSurvey = await getPool().catch(() => null);
      const gate = await checkUserEnforcementGate(req.user, 'lock_onestop', poolForSurvey);
      if (gate.blocked) {
        return res.status(428).json({
          success: false,
          code: 'SURVEY_REQUIRED',
          message: gate.message,
          blockers: gate.blockers
        });
      }
    }

    const {
      serviceId,
      serviceCode,
      formData = {},
      deliveryMethod = 'digital_pdf',
      postalAddress = '',
      studentPhone = '',
      studentEmail = '',
      attachmentsBase64 = [],
      isAlumni = false,
      studentFullName = '',
      studentUsername = '',
      studentClass = '',
      studentFaculty = '',
      nationalId = '',
      graduationYear = '',
    } = req.body || {};

    // 1. Tìm thủ tục
    const service = await ServiceCatalog.findOne({
      where: serviceId ? { id: serviceId } : { code: String(serviceCode || '').trim() },
    });

    if (!service || !service.isActive) {
      return res.status(404).json({
        success: false,
        message: 'Thủ tục hành chính không tồn tại hoặc đang tạm ngưng tiếp nhận!',
      });
    }

    // 2. Xác định người nộp (Sinh viên đăng nhập vs Cựu sinh viên)
    const isAlumniRequest = Boolean(isAlumni) || !req.user;
    if (isAlumniRequest && !service.allowAlumni) {
      return res.status(403).json({
        success: false,
        message: 'Thủ tục này yêu cầu đăng nhập tài khoản Sinh viên chính quy trên ứng dụng!',
      });
    }

    const finalFullName = String(
      (req.user ? req.user.fullName : studentFullName) || studentFullName || ''
    ).trim();
    const finalUsername = String(
      (req.user ? req.user.username : studentUsername) || studentUsername || ''
    ).trim();
    const finalNationalId = String(nationalId || '').trim();
    let finalPhone = String(studentPhone || req.user?.phone || '').trim();
    let finalEmail = String(studentEmail || req.user?.email || '').trim();
    let resolvedClass = String(req.user?.className || studentClass || '').trim();

    let dbProfile = null;
    if (req.user) {
      dbProfile = await resolveStudentContactFromDb(req.user);
      if (!finalPhone && dbProfile.phone) finalPhone = dbProfile.phone;
      if (!finalEmail && (dbProfile.schoolEmail || dbProfile.email)) {
        finalEmail = dbProfile.schoolEmail || dbProfile.email;
      }
      if ((!resolvedClass || resolvedClass === 'Chua cap nhat') && dbProfile.className) {
        resolvedClass = dbProfile.className;
      }
      if (!finalNationalId && dbProfile.idCard) {
        finalNationalId = dbProfile.idCard;
      }
    }

    if (!finalFullName) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp đầy đủ Họ và tên người làm thủ tục!',
      });
    }

    if (isAlumniRequest && (!finalNationalId || !finalPhone || !finalEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Cựu sinh viên vui lòng nhập đầy đủ Số CCCD/CMND, Số điện thoại và Email nhận kết quả!',
      });
    }

    // 3. Kiểm tra hình thức nhận kết quả hợp lệ
    const allowedDelivery = Array.isArray(service.deliveryOptions)
      ? service.deliveryOptions.map(normalizeDeliveryKey)
      : ['digital_pdf', 'office_pickup'];
    const normalizedRequestedDelivery = normalizeDeliveryKey(deliveryMethod);
    const chosenDelivery = allowedDelivery.includes(normalizedRequestedDelivery)
      ? normalizedRequestedDelivery
      : allowedDelivery[0] || 'digital_pdf';

    if (chosenDelivery === 'postal_delivery' && !String(postalAddress || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập địa chỉ nhận thư bảo đảm qua Bưu điện!',
      });
    }

    // 4. Chuẩn hóa danh sách môn thi (nếu có nhiều môn trong đơn Hoãn thi / Thi ghép) & kiểm tra các trường bắt buộc
    const selectedExams = sanitizeSelectedExams(formData?.selectedExams);
    const effectiveFormData = { ...(formData && typeof formData === 'object' ? formData : {}) };
    if (selectedExams.length > 0) {
      if (!effectiveFormData.courseName) {
        effectiveFormData.courseName = selectedExams
          .map((e) => (e.courseCode ? `${e.courseName} (${e.courseCode})` : e.courseName))
          .join('; ');
      }
      if (!effectiveFormData.courseCode) {
        effectiveFormData.courseCode = selectedExams.map((e) => e.courseCode).filter(Boolean).join(', ');
      }
      if (!effectiveFormData.examDate) {
        const dates = selectedExams.map((e) => e.examDate || e.examBatchName).filter(Boolean);
        effectiveFormData.examDate = dates.join('; ') || 'Theo lịch thi hiện hành';
      }
      if (!effectiveFormData.examBatchName) {
        const batches = Array.from(new Set(selectedExams.map((e) => e.examBatchName).filter(Boolean)));
        effectiveFormData.examBatchName = batches.join('; ') || 'Đợt thi sắp tới';
      }
    }

    const schemaFields = Array.isArray(service.formSchema) ? service.formSchema : [];
    const sanitizedFormData = {};
    for (const field of schemaFields) {
      const fieldName = field.name || field.key;
      if (fieldName === 'graduationYear') continue;
      const val = effectiveFormData[fieldName] ?? effectiveFormData[field.key];
      if (field.required && (val === undefined || val === null || String(val).trim() === '')) {
        return res.status(400).json({
          success: false,
          message: `Vui lòng điền thông tin bắt buộc: ${field.label || fieldName}!`,
        });
      }
      if (val !== undefined && fieldName) {
        sanitizedFormData[fieldName] = val;
      }
    }

    if (selectedExams.length > 0) {
      sanitizedFormData.selectedExams = selectedExams;
      sanitizedFormData.examCount = selectedExams.length;
    }

    // 4b. Kiểm tra thời hạn nộp đơn bắt buộc cho Khảo thí Một cửa:
    // - DANG_KY_THI_GHEP: trước ngày bắt đầu kỳ thi 02 tuần (14 ngày), áp dụng mọi hệ
    // - DON_HOAN_THI: tính đến hết ngày diễn ra môn thi
    if (service.code === 'DANG_KY_THI_GHEP' || service.code === 'DON_HOAN_THI') {
      const deadlinePool = await getPool().catch(() => null);
      const deadlineCheck = await validateExamOneStopSubmission({
        serviceCode: service.code,
        selectedExams,
        formData: effectiveFormData,
        studentTuafId: req.user?.tuafStudentId || null,
        pool: deadlinePool,
      });
      if (!deadlineCheck.valid) {
        return res.status(400).json({
          success: false,
          code: deadlineCheck.code,
          message: deadlineCheck.message,
          violations: deadlineCheck.violations,
        });
      }
    }
    if (dbProfile) {
      sanitizedFormData.studentProfile = {
        dob: dbProfile.dob || '',
        gender: dbProfile.gender || '',
        idCard: dbProfile.idCard || '',
        cohort: dbProfile.cohort || null,
        educationSystem: dbProfile.educationSystem || '',
        majorName: dbProfile.majorName || '',
        specializationName: dbProfile.specializationName || '',
        facultyName: dbProfile.facultyName || '',
        schoolEmail: dbProfile.schoolEmail || finalEmail || '',
        personalEmail: dbProfile.personalEmail || '',
      };
    }

    // Bảo toàn thêm các ghi chú bổ sung nếu có
    if (formData && formData.extraNote) {
      sanitizedFormData.extraNote = String(formData.extraNote).slice(0, 1000);
    }

    // 5. Xử lý tệp đính kèm (nếu có)
    const savedAttachments = [];
    if (Array.isArray(attachmentsBase64) && attachmentsBase64.length > 0) {
      if (attachmentsBase64.length > 5) {
        return res.status(400).json({
          success: false,
          message: 'Tối đa 5 tệp minh chứng đính kèm cho mỗi hồ sơ!',
        });
      }
      for (const item of attachmentsBase64) {
        const base64Str = typeof item === 'string' ? item : item?.base64 || item?.data;
        if (base64Str) {
          const uploaded = saveBase64Upload({
            base64Data: base64Str,
            subFolder: 'attachments',
          });
          savedAttachments.push({
            url: uploaded.fileUrl,
            name: (typeof item === 'object' && item?.name) || uploaded.fileName,
            size: uploaded.sizeBytes,
          });
        }
      }
    }

    if (
      isAttachmentRequired(service.requiresAttachment) &&
      savedAttachments.length === 0 &&
      (isAlumniRequest || req.body?.enforceAttachment)
    ) {
      return res.status(400).json({
        success: false,
        message: `Thủ tục này bắt buộc đính kèm minh chứng (${
          service.attachmentGuide || 'Ảnh chụp hoặc PDF'
        })!`,
      });
    }

    // 6. Tính lệ phí (Bao gồm số bản nếu có trường copies + phí bưu điện nếu chọn postal_delivery)
    const copies = Math.max(1, parseInt(sanitizedFormData.copies, 10) || 1);
    const baseFee = service.isPaid ? (Number(service.feeAmount) || 0) * copies : 0;
    const postalFee =
      chosenDelivery === 'postal_delivery' ? Number(service.postalFeeAmount) || 0 : 0;
    const totalFee = baseFee + postalFee;
    const approvalFlow = normalizeApprovalFlow(
      Array.isArray(req.body?.approvalFlow) && req.body.approvalFlow.length > 0
        ? req.body.approvalFlow
        : service.approvalFlow
    );

    // 6b. Tự động gắn chữ ký điện tử của Sinh viên (ưu tiên chữ ký tải trực tiếp hoặc chữ ký đã lưu sẵn trong hồ sơ)
    let studentSignatureUrl = '';
    let studentSignatureHash = '';
    let studentSignedAt = null;
    let studentSignatureDataUri = '';

    const inlineSigB64 = String(req.body?.signatureBase64 || '').trim();
    if (inlineSigB64) {
      const uploadedSig = saveBase64Upload({
        base64Data: inlineSigB64,
        subFolder: 'signatures',
        maxBytes: 2 * 1024 * 1024,
      });
      studentSignatureUrl = uploadedSig.fileUrl;
      studentSignatureDataUri = inlineSigB64.startsWith('data:image/') ? inlineSigB64 : uploadedSig.fileUrl;
      studentSignatureHash = computeSignatureHash({
        userId: req.user?.id || finalNationalId,
        username: finalUsername,
        base64Data: inlineSigB64,
      });
      studentSignedAt = new Date();
    } else if (req.user) {
      const savedSig = await UserSignature.findOne({
        where: { userId: req.user.id, isActive: true },
      });
      if (savedSig) {
        studentSignatureUrl = savedSig.signatureUrl;
        studentSignatureDataUri = savedSig.signatureDataUri || savedSig.signatureUrl;
        studentSignatureHash = savedSig.signatureHash || '';
        studentSignedAt = new Date();
      }
    }

    // Tự động lấy tên Khoa từ hồ sơ đầy đủ hoặc SQL Server
    let resolvedFaculty = String(dbProfile?.facultyName || req.user?.department || studentFaculty || '').trim();
    if (!resolvedFaculty && req.user?.tuafStudentId) {
      try {
        const pool = await getPool();
        const currSummary = await tuafQueries.getStudentCurriculumSummary(pool, req.user.tuafStudentId);
        if (currSummary?.facultyName) resolvedFaculty = currSummary.facultyName;
      } catch (_e) {}
    }

    const initialStatus = computeInitialStatusAfterStudentSubmit({ approvalFlow, totalFee });
    const initialPaymentStatus = totalFee > 0 ? 'unpaid' : 'not_required';

    // 7. Tính SLA Deadline (chỉ tính giờ hành chính T2-T6, trừ T7 & CN)
    const submittedAt = new Date();
    const deadlineAt = calculateBusinessDeadline(submittedAt, service.slaHours || 24);
    const requestCode = await generateNextRequestCode();
    const verifyQrCode = generateVerifyQrCode();

    const created = await ServiceRequest.create({
      requestCode,
      serviceId: service.id,
      serviceCode: service.code,
      serviceName: service.name,
      studentUserId: req.user ? req.user.id : null,
      studentUsername: finalUsername || null,
      studentFullName: finalFullName,
      studentEmail: finalEmail || null,
      studentPhone: finalPhone || null,
      studentClass: resolvedClass || null,
      studentFaculty: resolvedFaculty || null,
      isAlumni: isAlumniRequest,
      nationalId: finalNationalId || null,
      graduationYear: String(graduationYear || '').trim() || null,
      formData: sanitizedFormData,
      attachments: savedAttachments,
      approvalFlow,
      studentSignatureUrl,
      studentSignatureHash,
      studentSignedAt,
      deliveryMethod: chosenDelivery,
      postalAddress: chosenDelivery === 'postal_delivery' ? String(postalAddress).trim() : null,
      status: initialStatus,
      assignedDepartment: service.department,
      assignedTo: service.assigneeUserId || null,
      assignedStaffName: service.assigneeName || null,
      submittedAt,
      deadlineAt,
      feeAmount: totalFee,
      paymentStatus: initialPaymentStatus,
      verifyQrCode,
    });

    // Tự động tạo bản đơn điện tử đã nhúng thông tin hệ thống + chữ ký SV (không cần in/scan lại)
    try {
      const formArtifact = saveSignedApplicationForm({
        request: created,
        service,
        signatures: { student: studentSignatureDataUri || studentSignatureUrl },
      });
      created.signedFormPdfUrl = formArtifact.fileUrl;
      await created.save();
    } catch (formErr) {
      console.warn('⚠️ [OneStop] Không thể tạo file đơn điện tử:', formErr.message);
    }

    await ServiceRequestLog.create({
      requestId: created.id,
      actorId: req.user ? req.user.id : null,
      actorName: finalFullName,
      actorRole: isAlumniRequest ? 'alumni' : 'student',
      fromStatus: null,
      toStatus: initialStatus,
      action: initialStatus === 'pending_gvcn' || initialStatus === 'pending_faculty'
        ? 'REQUEST_SIGNATURES'
        : 'SUBMIT_REQUEST',
      note:
        initialStatus === 'pending_gvcn'
          ? `SV ký điện tử và gửi xin chữ ký GVCN (#${requestCode})`
          : initialStatus === 'pending_faculty'
          ? `SV ký điện tử và gửi xin chữ ký Ban Chủ nhiệm Khoa (#${requestCode})`
          : totalFee > 0
          ? `Khởi tạo hồ sơ #${requestCode} (Cần nộp lệ phí ${totalFee.toLocaleString('vi-VN')}đ)`
          : `Nộp hồ sơ trực tuyến #${requestCode}${studentSignatureUrl ? ' (đã gắn chữ ký điện tử SV)' : ''}`,
    });

    // 8. Định tuyến thông báo 2 kênh (App Push + Email @tuaf.edu.vn) theo đúng cấp duyệt hiện tại
    if (initialStatus === 'pending_gvcn') {
      await notifyGvcnForRequest(created, service);
    } else if (initialStatus === 'pending_faculty') {
      await notifyFacultyLeadersForRequest(created, service);
    } else if (initialStatus === 'submitted') {
      await notifyDepartmentStaffForRequest(created, service);
    }

    const fullRequest = await ServiceRequest.findByPk(created.id, {
      include: [
        { model: ServiceCatalog, as: 'service' },
        { model: ServiceRequestLog, as: 'logs' },
      ],
    });

    return res.status(201).json({
      success: true,
      message:
        initialStatus === 'pending_gvcn'
          ? 'Đã gắn chữ ký của bạn và chuyển đơn sang Giáo viên chủ nhiệm ký xác nhận!'
          : initialStatus === 'pending_faculty'
          ? 'Đã gắn chữ ký của bạn và chuyển đơn sang Ban Chủ nhiệm Khoa ký duyệt!'
          : totalFee > 0
          ? 'Đăng ký hồ sơ thành công! Vui lòng quét mã VietQR để thanh toán lệ phí và tải ảnh biên lai.'
          : 'Nộp hồ sơ thành công! Đơn đã được gắn chữ ký điện tử và chuyển tới bộ phận phụ trách.',
      data: enrichRequestPayload(fullRequest, service),
    });
  } catch (error) {
    console.error('❌ [OneStop] POST /requests error:', error.message);
    return res.status(400).json({
      success: false,
      message: error.message || 'Lỗi tạo hồ sơ Một cửa!',
    });
  }
});

/**
 * GET /api/services/my-requests
 * Lấy danh sách hồ sơ của Sinh viên đang đăng nhập
 */
router.get('/my-requests', authMiddleware, async (req, res) => {
  try {
    const whereClause = {
      [Op.or]: [
        { studentUserId: req.user.id },
        ...(req.user.username ? [{ studentUsername: req.user.username }] : []),
      ],
    };

    if (req.query.status) {
      whereClause.status = String(req.query.status).trim();
    }

    const rows = await ServiceRequest.findAll({
      where: whereClause,
      include: [
        { model: ServiceCatalog, as: 'service' },
        {
          model: ServiceRequestLog,
          as: 'logs',
          separate: true,
          order: [['createdAt', 'ASC']],
        },
      ],
      order: [['createdAt', 'DESC']],
    });

    const enriched = rows.map((r) => enrichRequestPayload(r, r.service));
    const studentContact = await resolveStudentContactFromDb(req.user);
    return res.json({
      success: true,
      data: enriched,
      studentContact,
      studentProfile: studentContact,
    });
  } catch (error) {
    console.error('❌ [OneStop] GET /my-requests error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi tải danh sách hồ sơ của bạn!',
    });
  }
});

/**
 * GET /api/services/requests/:id
 * Xem chi tiết 1 hồ sơ kèm timeline, SLA và VietQR
 */
router.get('/requests/:id', optionalAuth, async (req, res) => {
  try {
    const requestRow = await ServiceRequest.findByPk(req.params.id, {
      include: [
        { model: ServiceCatalog, as: 'service' },
        {
          model: ServiceRequestLog,
          as: 'logs',
          separate: true,
          order: [['createdAt', 'ASC']],
        },
      ],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ!',
      });
    }

    if (!canAccessStudentRequest(req, requestRow)) {
      return res.status(403).json({
        success: false,
        message: 'Bạn không có quyền truy cập hồ sơ này!',
      });
    }

    return res.json({
      success: true,
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] GET /requests/:id error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi tải chi tiết hồ sơ!',
    });
  }
});

/**
 * POST /api/services/requests/:id/upload-receipt
 * Sinh viên / Cựu sinh viên tải lên ảnh chụp màn hình biên lai chuyển khoản VietQR
 * hoặc nộp bổ sung minh chứng khi hồ sơ ở trạng thái need_more_info
 */
router.post('/requests/:id/upload-receipt', optionalAuth, async (req, res) => {
  try {
    const requestRow = await ServiceRequest.findByPk(req.params.id, {
      include: [{ model: ServiceCatalog, as: 'service' }],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ!',
      });
    }

    if (!canAccessStudentRequest(req, requestRow)) {
      return res.status(403).json({
        success: false,
        message: 'Bạn không có quyền cập nhật hồ sơ này!',
      });
    }

    const { receiptBase64, supplementaryBase64, note = '' } = req.body || {};

    // Trường hợp 1: Bổ sung hồ sơ khi trạng thái là need_more_info
    if (supplementaryBase64 || requestRow.status === 'need_more_info') {
      const prevStatus = requestRow.status;
      const currentAttachments = Array.isArray(requestRow.attachments)
        ? [...requestRow.attachments]
        : [];

      if (supplementaryBase64) {
        const uploaded = saveBase64Upload({
          base64Data: supplementaryBase64,
          subFolder: 'attachments',
        });
        currentAttachments.push({
          url: uploaded.fileUrl,
          name: uploaded.fileName,
          size: uploaded.sizeBytes,
        });
      }

      const nextStatus =
        Number(requestRow.feeAmount || 0) > 0 && requestRow.paymentStatus !== 'confirmed'
          ? 'payment_review'
          : 'submitted';

      requestRow.attachments = currentAttachments;
      requestRow.status = nextStatus;
      if (note) {
        requestRow.formData = {
          ...(requestRow.formData || {}),
          studentSupplementNote: String(note).slice(0, 1000),
        };
      }
      await requestRow.save();

      await ServiceRequestLog.create({
        requestId: requestRow.id,
        actorId: req.user ? req.user.id : null,
        actorName: requestRow.studentFullName,
        actorRole: requestRow.isAlumni ? 'alumni' : 'student',
        fromStatus: prevStatus,
        toStatus: nextStatus,
        action: 'SUPPLEMENT_INFO',
        note: note || 'Sinh viên đã bổ sung minh chứng / thông tin theo yêu cầu.',
      });

      await notifyNewRequest(requestRow, requestRow.service);

      return res.json({
        success: true,
        message: 'Đã gửi bổ sung thông tin hồ sơ thành công!',
        data: enrichRequestPayload(requestRow, requestRow.service),
      });
    }

    // Trường hợp 2: Tải ảnh biên lai thanh toán VietQR
    if (!receiptBase64) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng chọn ảnh chụp màn hình biên lai chuyển khoản để tải lên!',
      });
    }

    const uploadedReceipt = saveBase64Upload({
      base64Data: receiptBase64,
      subFolder: 'receipts',
    });

    const prevStatus = requestRow.status;
    requestRow.paymentProofUrl = uploadedReceipt.fileUrl;
    requestRow.paymentStatus = 'pending_review';
    requestRow.status = 'payment_review';
    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: req.user ? req.user.id : null,
      actorName: requestRow.studentFullName,
      actorRole: requestRow.isAlumni ? 'alumni' : 'student',
      fromStatus: prevStatus,
      toStatus: 'payment_review',
      action: 'UPLOAD_RECEIPT',
      note: note
        ? `Tải lên biên lai chuyển khoản: ${String(note).slice(0, 300)}`
        : 'Đã tải lên ảnh biên lai chuyển khoản lệ phí.',
      attachments: [uploadedReceipt.fileUrl],
    });

    await notifyReceiptUploaded(requestRow, requestRow.service);

    return res.json({
      success: true,
      message: 'Đã tải lên biên lai lệ phí! Cán bộ phụ trách sẽ đối soát và xử lý hồ sơ của bạn.',
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] POST /requests/:id/upload-receipt error:', error.message);
    return res.status(400).json({
      success: false,
      message: error.message || 'Lỗi tải lên tệp minh chứng / biên lai!',
    });
  }
});

/**
 * POST /api/services/requests/:id/cancel
 * Sinh viên hủy yêu cầu khi cán bộ chưa xử lý
 */
router.post('/requests/:id/cancel', optionalAuth, async (req, res) => {
  try {
    const requestRow = await ServiceRequest.findByPk(req.params.id, {
      include: [{ model: ServiceCatalog, as: 'service' }],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ!',
      });
    }

    if (!canAccessStudentRequest(req, requestRow)) {
      return res.status(403).json({
        success: false,
        message: 'Bạn không có quyền hủy hồ sơ này!',
      });
    }

    if (!['pending_payment', 'payment_review', 'submitted', 'need_more_info'].includes(requestRow.status)) {
      return res.status(400).json({
        success: false,
        message: 'Hồ sơ đang được xử lý hoặc đã hoàn tất nên không thể hủy!',
      });
    }

    const prevStatus = requestRow.status;
    requestRow.status = 'cancelled';
    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: req.user ? req.user.id : null,
      actorName: requestRow.studentFullName,
      actorRole: requestRow.isAlumni ? 'alumni' : 'student',
      fromStatus: prevStatus,
      toStatus: 'cancelled',
      action: 'CANCEL_REQUEST',
      note: req.body?.reason
        ? `Người nộp hủy yêu cầu: ${String(req.body.reason).slice(0, 300)}`
        : 'Người nộp chủ động hủy yêu cầu.',
    });

    return res.json({
      success: true,
      message: 'Đã hủy yêu cầu thủ tục thành công!',
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] POST /requests/:id/cancel error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi hủy hồ sơ!',
    });
  }
});

/**
 * POST /api/services/requests/:id/rate
 * Sinh viên đánh giá chất lượng phục vụ (1-5 sao + 3 tiêu chí)
 */
router.post('/requests/:id/rate', optionalAuth, async (req, res) => {
  try {
    const requestRow = await ServiceRequest.findByPk(req.params.id);
    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ!',
      });
    }

    if (!canAccessStudentRequest(req, requestRow)) {
      return res.status(403).json({
        success: false,
        message: 'Bạn không có quyền đánh giá hồ sơ này!',
      });
    }

    if (!['ready_for_pickup', 'completed'].includes(requestRow.status)) {
      return res.status(400).json({
        success: false,
        message: 'Chỉ có thể đánh giá sau khi hồ sơ đã có kết quả hoặc hoàn tất!',
      });
    }

    const ratingNum = parseInt(req.body?.rating, 10);
    if (Number.isNaN(ratingNum) || ratingNum < 1 || ratingNum > 5) {
      return res.status(400).json({
        success: false,
        message: 'Điểm đánh giá phải từ 1 đến 5 sao!',
      });
    }

    requestRow.rating = ratingNum;
    requestRow.ratingCriteria =
      req.body?.ratingCriteria && typeof req.body.ratingCriteria === 'object'
        ? req.body.ratingCriteria
        : {
            speed: ratingNum,
            attitude: ratingNum,
            clarity: ratingNum,
          };
    requestRow.ratingComment = req.body?.ratingComment
      ? String(req.body.ratingComment).slice(0, 1000)
      : null;
    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: req.user ? req.user.id : null,
      actorName: requestRow.studentFullName,
      actorRole: requestRow.isAlumni ? 'alumni' : 'student',
      fromStatus: requestRow.status,
      toStatus: requestRow.status,
      action: 'RATE_SERVICE',
      note: `Đánh giá ${ratingNum}/5 sao${
        requestRow.ratingComment ? `: "${requestRow.ratingComment}"` : ''
      }`,
    });

    return res.json({
      success: true,
      message: 'Cảm ơn bạn đã đánh giá chất lượng phục vụ Một cửa TUAF!',
      data: enrichRequestPayload(requestRow),
    });
  } catch (error) {
    console.error('❌ [OneStop] POST /requests/:id/rate error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi gửi đánh giá dịch vụ!',
    });
  }
});

// ============================================================================
// 2. STAFF WORKBENCH & HOMEROOM ENDPOINTS (/api/services/staff/* & /api/services/homeroom/*)
// ============================================================================

/**
 * GET /api/services/staff/my-role
 * Kiểm tra xem tài khoản Giảng viên / Cán bộ đang đăng nhập có được Admin gán làm
 * Chuyên viên thụ lý Một cửa hay không (để ẩn/hiện mục "Xử Lý Một Cửa" trên App Giảng viên)
 */
router.get('/staff/my-role', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    if (!['lecturer', 'inspector', 'admin'].includes(user.role)) {
      return res.json({
        success: true,
        isAssignedStaff: false,
        assignedServices: [],
        pendingCount: 0,
      });
    }

    const allServices = await ServiceCatalog.findAll({
      order: [
        ['displayOrder', 'ASC'],
        ['id', 'ASC'],
      ],
    });

    const assignedServices =
      user.role === 'admin'
        ? allServices
        : allServices.filter((srv) => isStaffAssignedToService(user, srv));

    const assignedServiceIds = assignedServices.map((s) => s.id);
    let pendingCount = 0;

    if (user.role === 'admin' || assignedServiceIds.length > 0) {
      const wherePending = {
        status: { [Op.in]: ['payment_review', 'submitted', 'processing'] },
      };
      if (user.role !== 'admin') {
        wherePending[Op.or] = [
          { serviceId: { [Op.in]: assignedServiceIds } },
          { assignedTo: user.id },
        ];
      }
      pendingCount = await ServiceRequest.count({ where: wherePending });
    } else {
      const directCount = await ServiceRequest.count({
        where: {
          assignedTo: user.id,
          status: { [Op.in]: ['payment_review', 'submitted', 'processing'] },
        },
      });
      pendingCount = directCount;
    }

    const isAssignedStaff =
      user.role === 'admin' || assignedServices.length > 0 || pendingCount > 0;

    // Kiểm tra quyền Ban Chủ nhiệm Khoa (từ bảng FacultyLeaders)
    const leaderRoles = await FacultyLeader.findAll({
      where: {
        isActive: true,
        [Op.or]: [
          { leaderUserId: user.id },
          { leaderUsername: { [Op.iLike]: String(user.username || '') } },
        ],
      },
    });
    const isFacultyLeader = user.role === 'admin' || leaderRoles.length > 0;
    let facultyPendingCount = 0;
    if (isFacultyLeader) {
      const pendingFacRows = await ServiceRequest.findAll({ where: { status: 'pending_faculty' } });
      facultyPendingCount =
        user.role === 'admin'
          ? pendingFacRows.length
          : pendingFacRows.filter((r) => isFacultyLeaderAuthorizedForFaculty(leaderRoles, r.studentFaculty)).length;
    }

    return res.json({
      success: true,
      isAssignedStaff,
      isFacultyLeader,
      facultyLeaderRoles: leaderRoles.map((r) => ({
        id: r.id,
        facultyId: r.facultyId,
        facultyName: r.facultyName,
        roleTitle: r.roleTitle,
      })),
      facultyPendingCount,
      assignedServices: assignedServices.map((s) => ({
        id: s.id,
        code: s.code,
        name: s.name,
        department: s.department,
      })),
      pendingCount,
    });
  } catch (error) {
    console.error('❌ [OneStop] GET /staff/my-role error:', error.message);
    return res.status(500).json({
      success: false,
      isAssignedStaff: false,
      assignedServices: [],
      pendingCount: 0,
    });
  }
});

/**
 * GET /api/services/homeroom/:idLop/requests
 * Giáo viên chủ nhiệm (GVCN) xem danh sách hồ sơ Một cửa của sinh viên thuộc lớp mình chủ nhiệm
 */
router.get('/homeroom/:idLop/requests', authMiddleware, requireHomeroomOf, async (req, res) => {
  try {
    const { pool, idLop } = req.homeroom;
    const regResult = await tuafQueries.getHomeroomStudentsRegistration(
      pool,
      idLop,
      1,
      '2026-2027'
    );
    const students = regResult?.students || [];
    const studentCodes = students
      .map((s) => String(s.studentCode || '').trim())
      .filter(Boolean);
    const className = String(regResult?.className || '').trim();
    const classCode = String(regResult?.classCode || '').trim();

    const orConditions = [];
    if (studentCodes.length > 0) {
      orConditions.push({ studentUsername: { [Op.in]: studentCodes } });
    }
    if (className) {
      orConditions.push({ studentClass: { [Op.iLike]: `%${className}%` } });
    }
    if (classCode && classCode !== className) {
      orConditions.push({ studentClass: { [Op.iLike]: `%${classCode}%` } });
    }

    if (orConditions.length === 0) {
      return res.json({
        success: true,
        className,
        classCode,
        data: [],
      });
    }

    const rows = await ServiceRequest.findAll({
      where: { [Op.or]: orConditions },
      include: [
        { model: ServiceCatalog, as: 'service' },
        {
          model: ServiceRequestLog,
          as: 'logs',
          separate: true,
          order: [['createdAt', 'ASC']],
        },
      ],
      order: [['createdAt', 'DESC']],
      limit: 100,
    });

    return res.json({
      success: true,
      className,
      classCode,
      data: rows.map((r) => enrichRequestPayload(r, r.service)),
    });
  } catch (error) {
    console.error('❌ [OneStop] GET /homeroom/:idLop/requests error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Không thể tải danh sách hồ sơ Một cửa của lớp chủ nhiệm!',
    });
  }
});

/**
 * POST /api/services/homeroom/:idLop/requests/:requestId/note
 * Giáo viên chủ nhiệm (GVCN) ghi ý kiến xác nhận / nhận xét vào hồ sơ Một cửa của sinh viên lớp mình
 */
router.post(
  '/homeroom/:idLop/requests/:requestId/note',
  authMiddleware,
  requireHomeroomOf,
  async (req, res) => {
    try {
      const { pool, idLop } = req.homeroom;
      const homeroomNote = String(req.body?.homeroomNote || '').trim();
      if (!homeroomNote) {
        return res.status(400).json({
          success: false,
          message: 'Vui lòng nhập ý kiến xác nhận / nhận xét của Giáo viên chủ nhiệm!',
        });
      }

      const requestRow = await ServiceRequest.findByPk(req.params.requestId, {
        include: [{ model: ServiceCatalog, as: 'service' }],
      });
      if (!requestRow) {
        return res.status(404).json({
          success: false,
          message: 'Không tìm thấy hồ sơ Một cửa!',
        });
      }

      // Kiểm tra sinh viên có thực sự thuộc lớp chủ nhiệm idLop không
      if (requestRow.studentUsername) {
        const studentInClass = await tuafQueries.findStudentInClass(
          pool,
          idLop,
          requestRow.studentUsername
        );
        if (!studentInClass) {
          return res.status(403).json({
            success: false,
            message: 'Sinh viên của hồ sơ này không thuộc lớp bạn đang chủ nhiệm!',
          });
        }
      }

      const teacherName = req.user.fullName || req.user.username;
      requestRow.homeroomNote = homeroomNote.slice(0, 1000);
      requestRow.homeroomNotedBy = teacherName;
      requestRow.homeroomNotedAt = new Date();
      await requestRow.save();

      await ServiceRequestLog.create({
        requestId: requestRow.id,
        actorId: req.user.id,
        actorName: `GVCN ${teacherName}`,
        actorRole: 'staff',
        fromStatus: requestRow.status,
        toStatus: requestRow.status,
        action: 'HOMEROOM_NOTE',
        note: `[Ý kiến GVCN - ${teacherName}]: ${requestRow.homeroomNote}`,
      });

      return res.json({
        success: true,
        message: 'Đã lưu ý kiến xác nhận của Giáo viên chủ nhiệm vào hồ sơ!',
        data: enrichRequestPayload(requestRow, requestRow.service),
      });
    } catch (error) {
      console.error('❌ [OneStop] POST /homeroom/:idLop/requests/:requestId/note error:', error.message);
      return res.status(500).json({
        success: false,
        message: 'Lỗi lưu ý kiến Giáo viên chủ nhiệm!',
      });
    }
  }
);

/**
 * Helper: Gửi thông báo 2 kênh (App Push + Email @tuaf.edu.vn) cho GVCN khi có đơn chờ ký (pending_gvcn)
 */
async function notifyGvcnForRequest(requestRow, service) {
  try {
    const className = String(requestRow?.studentClass || '').trim();
    if (!className) return { pushSent: 0, emailSent: false };
    const pool = await getPool().catch(() => null);
    if (!pool) return { pushSent: 0, emailSent: false };

    const { sql } = require('../services/namvietConnector');
    const gvcnRes = await pool.request()
      .input('cls', sql.NVarChar(100), className)
      .query(`
        SELECT TOP 1 gv.Id_cb, cb.Ho_ten, cb.Ma_cb, cb.Email
        FROM STU_GiaoVienChuNghiem gv
        JOIN STU_Lop l ON gv.ID_lop = l.ID_lop
        LEFT JOIN HR_LYLICH cb ON gv.Id_cb = cb.ID_cb
        WHERE l.Ten_lop = @cls OR l.Ma_lop = @cls
        ORDER BY gv.Nam_hoc DESC
      `);
    const gvRow = gvcnRes.recordset?.[0];
    if (!gvRow) return { pushSent: 0, emailSent: false };

    const userIds = [];
    const emails = [];
    if (gvRow.Email && String(gvRow.Email).includes('@')) {
      emails.push(String(gvRow.Email).trim());
    }

    const userOr = [];
    if (gvRow.Id_cb) userOr.push({ tuafStudentId: { [Op.iLike]: String(gvRow.Id_cb) } });
    if (gvRow.Ma_cb) userOr.push({ username: { [Op.iLike]: String(gvRow.Ma_cb).trim() } });
    if (userOr.length > 0) {
      const gvUsers = await User.findAll({
        where: { role: { [Op.in]: ['lecturer', 'inspector'] }, [Op.or]: userOr },
      });
      for (const u of gvUsers) {
        userIds.push(u.id);
        if (u.email && u.email.includes('@')) emails.push(u.email.trim());
      }
    }

    return await notifyApprovalStepPending({
      recipientUserIds: userIds,
      recipientEmails: emails,
      recipientName: gvRow.Ho_ten || 'Giáo viên chủ nhiệm',
      roleLabel: 'GVCN',
      action: 'gvcn_sign',
      request: requestRow,
      service,
    });
  } catch (err) {
    console.warn('⚠️ [OneStop] Lỗi gửi thông báo GVCN:', err.message);
    return { pushSent: 0, emailSent: false };
  }
}

/**
 * Helper: Gửi thông báo 2 kênh (App Push + Email @tuaf.edu.vn) cho Ban Chủ nhiệm Khoa khi có hồ sơ chờ Khoa ký
 */
async function notifyFacultyLeadersForRequest(requestRow, service) {
  try {
    const allLeaders = await FacultyLeader.findAll({ where: { isActive: true } });
    const matching = allLeaders.filter((l) =>
      isFacultyLeaderAuthorizedForFaculty([l], requestRow.studentFaculty)
    );
    const userIds = [];
    const emails = [];
    const names = [];

    for (const leader of matching) {
      if (leader.leaderFullName) names.push(leader.leaderFullName);
      if (leader.leaderEmail && leader.leaderEmail.includes('@')) {
        emails.push(leader.leaderEmail.trim());
      }
      let targetUserId = leader.leaderUserId;
      let matchedUser = null;
      if (!targetUserId && leader.leaderUsername) {
        matchedUser = await User.findOne({
          where: { username: { [Op.iLike]: leader.leaderUsername } },
        });
        if (matchedUser) targetUserId = matchedUser.id;
      }
      if (targetUserId) userIds.push(targetUserId);
      if (matchedUser?.email && matchedUser.email.includes('@')) {
        emails.push(matchedUser.email.trim());
      }
      // Tra thêm email từ HR_LYLICH nếu FacultyLeader chưa cấu hình email
      if (!leader.leaderEmail && leader.leaderUsername) {
        try {
          const pool = await getPool().catch(() => null);
          if (pool) {
            const { sql } = require('../services/namvietConnector');
            const r = await pool.request()
              .input('maCb', sql.NVarChar(50), String(leader.leaderUsername).trim())
              .query(`SELECT TOP 1 Email FROM HR_LYLICH WHERE UPPER(Ma_cb) = UPPER(@maCb)`);
            const hrEmail = r.recordset?.[0]?.Email;
            if (hrEmail && String(hrEmail).includes('@')) emails.push(String(hrEmail).trim());
          }
        } catch (_e) {}
      }
    }

    return await notifyApprovalStepPending({
      recipientUserIds: userIds,
      recipientEmails: emails,
      recipientName: names.length > 0 ? names.join(', ') : `Ban Chủ nhiệm Khoa ${requestRow.studentFaculty || ''}`.trim(),
      roleLabel: 'Ban Chủ nhiệm Khoa',
      action: 'faculty_sign',
      request: requestRow,
      service,
    });
  } catch (err) {
    console.warn('⚠️ [OneStop] Lỗi gửi thông báo BCN Khoa:', err.message);
    return { pushSent: 0, emailSent: false };
  }
}

/**
 * Helper: Gửi thông báo 2 kênh (App Push tới mọi cán bộ phụ trách + Email Phòng Đào tạo/CTSV)
 */
async function notifyDepartmentStaffForRequest(requestRow, service) {
  try {
    const extraStaffUserIds = [];
    const extraStaffEmails = [];
    const assignedUsernames = parseAssigneeUsernames(service?.assigneeUsername || '');
    if (assignedUsernames.length > 0) {
      const staffUsers = await User.findAll({
        where: {
          [Op.or]: assignedUsernames.map((uname) => ({ username: { [Op.iLike]: uname } })),
        },
      });
      for (const u of staffUsers) {
        extraStaffUserIds.push(u.id);
        if (u.email && u.email.includes('@')) extraStaffEmails.push(u.email.trim());
      }
    }
    if (service?.leaderEmail && service.leaderEmail.includes('@')) {
      extraStaffEmails.push(service.leaderEmail.trim());
    }
    await notifyNewRequest(requestRow, service, { extraStaffUserIds, extraStaffEmails });
  } catch (err) {
    console.warn('⚠️ [OneStop] Lỗi gửi thông báo Phòng ban:', err.message);
  }
}

/**
 * GET /api/services/signatures/me
 * Lấy chữ ký điện tử đã lưu của người dùng hiện tại (SV / GVCN / BCN Khoa / Cán bộ)
 */
router.get('/signatures/me', authMiddleware, async (req, res) => {
  try {
    const sig = await UserSignature.findOne({
      where: { userId: req.user.id, isActive: true },
    });
    return res.json({
      success: true,
      hasSignature: Boolean(sig),
      data: sig
        ? {
            id: sig.id,
            method: sig.method,
            signatureUrl: sig.signatureUrl,
            signatureDataUri: sig.signatureDataUri,
            signatureHash: sig.signatureHash,
            updatedAt: sig.updatedAt,
          }
        : null,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Không thể tải chữ ký cá nhân!' });
  }
});

/**
 * POST /api/services/signatures/me
 * Lưu / cập nhật chữ ký điện tử (vẽ tay hoặc tải ảnh lên) gắn định danh tài khoản
 */
router.post('/signatures/me', authMiddleware, async (req, res) => {
  try {
    const { signatureBase64, method = 'draw' } = req.body || {};
    if (!signatureBase64 || typeof signatureBase64 !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng vẽ chữ ký hoặc chọn ảnh chữ ký trước khi lưu!',
      });
    }
    const cleanMethod = method === 'upload' ? 'upload' : 'draw';
    const uploaded = saveBase64Upload({
      base64Data: signatureBase64,
      subFolder: 'signatures',
      maxBytes: 2 * 1024 * 1024,
    });
    const signatureHash = computeSignatureHash({
      userId: req.user.id,
      username: req.user.username,
      base64Data: signatureBase64,
    });
    const compactDataUri =
      signatureBase64.startsWith('data:image/') && signatureBase64.length <= 350000
        ? signatureBase64
        : null;

    await UserSignature.upsert({
      userId: req.user.id,
      username: req.user.username,
      fullName: req.user.fullName || req.user.username,
      role: req.user.role,
      method: cleanMethod,
      signatureUrl: uploaded.fileUrl,
      signatureDataUri: compactDataUri,
      signatureHash,
      isActive: true,
    });

    const saved = await UserSignature.findOne({ where: { userId: req.user.id } });
    return res.json({
      success: true,
      message: 'Đã lưu chữ ký điện tử gắn với tài khoản của bạn!',
      data: {
        id: saved.id,
        method: saved.method,
        signatureUrl: saved.signatureUrl,
        signatureDataUri: saved.signatureDataUri,
        signatureHash: saved.signatureHash,
        updatedAt: saved.updatedAt,
      },
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message || 'Không thể lưu chữ ký điện tử!',
    });
  }
});

/**
 * DELETE /api/services/signatures/me
 * Xóa mẫu chữ ký cá nhân hiện tại
 */
router.delete('/signatures/me', authMiddleware, async (req, res) => {
  try {
    await UserSignature.destroy({ where: { userId: req.user.id } });
    return res.json({ success: true, message: 'Đã xóa mẫu chữ ký cá nhân!' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Không thể xóa chữ ký!' });
  }
});

/**
 * GET /api/services/deferred-exams/opportunities
 * Danh sách các môn SV đã hoãn thi và sắp có đợt thi tổ chức -> gợi ý 1 chạm đăng ký Thi ghép
 */
router.get('/deferred-exams/opportunities', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'student') {
      return res.json({ success: true, data: [] });
    }
    const opportunities = await getStudentDeferredExamOpportunities(req.user);
    return res.json({
      success: true,
      total: opportunities.length,
      data: opportunities,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Không thể kiểm tra danh sách môn hoãn thi!' });
  }
});

/**
 * GET /api/services/exam-context
 * Tải ngữ cảnh 2 Tab cho dịch vụ Xin hoãn thi & Đăng ký thi ghép (lịch thi sắp tới + môn đã hoãn + đợt thi sắp mở)
 */
router.get('/exam-context', authMiddleware, async (req, res) => {
  try {
    if (req.user.role !== 'student') {
      return res.json({
        success: true,
        data: { deferrableExams: [], deferredCourses: [], upcomingBatches: [] },
      });
    }
    const studentProfile = await resolveStudentContactFromDb(req.user);
    const context = await getStudentExamOneStopContext(req.user, { studentProfile });
    return res.json({
      success: true,
      data: context,
      studentProfile,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Không thể tải danh sách lịch thi & đợt thi sắp mở!',
    });
  }
});

/**
 * POST /api/services/homeroom/:idLop/requests/:requestId/sign
 * GVCN ký duyệt (hoặc từ chối) đơn Một cửa của sinh viên lớp mình -> chuyển sang BCN Khoa hoặc Cán bộ phòng
 */
router.post(
  '/homeroom/:idLop/requests/:requestId/sign',
  authMiddleware,
  requireHomeroomOf,
  async (req, res) => {
    try {
      const { pool, idLop } = req.homeroom;
      const approved = req.body?.approved !== false;
      const note = String(req.body?.note || req.body?.homeroomNote || '').trim();

      const requestRow = await ServiceRequest.findByPk(req.params.requestId, {
        include: [{ model: ServiceCatalog, as: 'service' }],
      });
      if (!requestRow) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ Một cửa!' });
      }
      if (requestRow.status !== 'pending_gvcn') {
        return res.status(400).json({
          success: false,
          message: `Hồ sơ hiện không ở trạng thái chờ GVCN ký (${requestRow.status})!`,
        });
      }

      if (requestRow.studentUsername) {
        const studentInClass = await tuafQueries.findStudentInClass(pool, idLop, requestRow.studentUsername);
        if (!studentInClass) {
          return res.status(403).json({
            success: false,
            message: 'Sinh viên của hồ sơ này không thuộc lớp bạn đang chủ nhiệm!',
          });
        }
      }

      let gvcnSigUrl = '';
      let gvcnSigDataUri = '';
      if (approved) {
        const inlineSig = String(req.body?.signatureBase64 || '').trim();
        if (inlineSig) {
          const uploaded = saveBase64Upload({ base64Data: inlineSig, subFolder: 'signatures', maxBytes: 2 * 1024 * 1024 });
          gvcnSigUrl = uploaded.fileUrl;
          gvcnSigDataUri = inlineSig.startsWith('data:image/') ? inlineSig : uploaded.fileUrl;
        } else {
          const savedSig = await UserSignature.findOne({ where: { userId: req.user.id, isActive: true } });
          if (!savedSig) {
            return res.status(400).json({
              success: false,
              message: 'Thầy/Cô chưa tạo chữ ký điện tử trong Hồ sơ! Vui lòng vẽ hoặc tải ảnh chữ ký trước khi ký duyệt.',
            });
          }
          gvcnSigUrl = savedSig.signatureUrl;
          gvcnSigDataUri = savedSig.signatureDataUri || savedSig.signatureUrl;
        }
      }

      const prevStatus = requestRow.status;
      const nextStatus = computeNextStatusAfterGvcnSign({
        approvalFlow: requestRow.approvalFlow,
        totalFee: requestRow.feeAmount,
        approved,
      });

      const teacherName = req.user.fullName || req.user.username;
      requestRow.status = nextStatus;
      requestRow.homeroomNote = note || (approved ? 'Đồng ý xác nhận' : 'Từ chối xác nhận');
      requestRow.homeroomNotedBy = teacherName;
      requestRow.homeroomNotedAt = new Date();
      if (approved) {
        requestRow.gvcnSignatureUrl = gvcnSigUrl;
        requestRow.gvcnSignedBy = teacherName;
        requestRow.gvcnSignedAt = new Date();
      }

      // Cập nhật lại bản đơn điện tử đã nhúng chữ ký SV + GVCN
      try {
        const studentSig = requestRow.studentUserId
          ? await UserSignature.findOne({ where: { userId: requestRow.studentUserId, isActive: true } })
          : null;
        const formArtifact = saveSignedApplicationForm({
          request: requestRow,
          service: requestRow.service,
          signatures: {
            student: studentSig?.signatureDataUri || requestRow.studentSignatureUrl,
            gvcn: gvcnSigDataUri || gvcnSigUrl,
          },
        });
        requestRow.signedFormPdfUrl = formArtifact.fileUrl;
      } catch (_e) {}

      await requestRow.save();

      await ServiceRequestLog.create({
        requestId: requestRow.id,
        actorId: req.user.id,
        actorName: `GVCN ${teacherName}`,
        actorRole: 'staff',
        fromStatus: prevStatus,
        toStatus: nextStatus,
        action: approved ? 'GVCN_SIGNED' : 'GVCN_REJECTED',
        note: approved
          ? `[GVCN đã ký xác nhận] ${note || 'Đồng ý chuyển tiếp'}`
          : `[GVCN từ chối] ${note || 'Chưa đủ điều kiện xác nhận'}`,
      });

      if (nextStatus === 'pending_faculty') {
        await notifyFacultyLeadersForRequest(requestRow, requestRow.service);
      } else if (nextStatus === 'submitted') {
        await notifyDepartmentStaffForRequest(requestRow, requestRow.service);
      }
      await notifyStudentStatusUpdate(requestRow, {
        title: approved
          ? `✅ GVCN đã ký xác nhận hồ sơ #${requestRow.requestCode}`
          : `❌ GVCN từ chối hồ sơ #${requestRow.requestCode}`,
        body: approved
          ? nextStatus === 'pending_faculty'
            ? `GVCN ${teacherName} đã ký xác nhận đơn "${requestRow.serviceName}" và chuyển tới Ban Chủ nhiệm Khoa phê duyệt.`
            : `GVCN ${teacherName} đã ký xác nhận đơn "${requestRow.serviceName}" và chuyển tới ${requestRow.assignedDepartment} xử lý.`
          : `GVCN ${teacherName} đã từ chối đơn "${requestRow.serviceName}". Lý do: ${requestRow.homeroomNote}`,
      });

      return res.json({
        success: true,
        message: approved
          ? nextStatus === 'pending_faculty'
            ? 'GVCN đã ký xác nhận và chuyển đơn sang Ban Chủ nhiệm Khoa!'
            : 'GVCN đã ký xác nhận và chuyển đơn tới Cán bộ phòng ban phụ trách!'
          : 'Đã từ chối đơn và thông báo tới sinh viên!',
        data: enrichRequestPayload(requestRow, requestRow.service),
      });
    } catch (error) {
      console.error('❌ [OneStop] POST /homeroom/:idLop/requests/:requestId/sign error:', error.message);
      return res.status(500).json({ success: false, message: 'Lỗi xử lý ký duyệt GVCN!' });
    }
  }
);

/**
 * GET /api/services/faculty/requests
 * Ban Chủ nhiệm Khoa xem danh sách hồ sơ chờ ký duyệt hoặc đã ký của Khoa mình
 */
router.get('/faculty/requests', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    if (!['lecturer', 'inspector', 'admin'].includes(user.role)) {
      return res.status(403).json({ success: false, message: 'Chức năng chỉ dành cho Ban Chủ nhiệm Khoa!' });
    }

    const leaderRoles = await FacultyLeader.findAll({
      where: {
        isActive: true,
        [Op.or]: [
          { leaderUserId: user.id },
          { leaderUsername: { [Op.iLike]: String(user.username || '') } },
        ],
      },
    });
    if (user.role !== 'admin' && leaderRoles.length === 0) {
      return res.status(403).json({
        success: false,
        message: 'Tài khoản chưa được phân quyền Ban Chủ nhiệm Khoa!',
      });
    }

    const statusFilter = req.query.status ? String(req.query.status).trim() : null;
    const where = statusFilter
      ? { status: statusFilter }
      : {
          [Op.or]: [
            { status: 'pending_faculty' },
            { facultySignedAt: { [Op.ne]: null } },
          ],
        };

    const rows = await ServiceRequest.findAll({
      where,
      include: [
        { model: ServiceCatalog, as: 'service' },
        { model: ServiceRequestLog, as: 'logs', separate: true, order: [['createdAt', 'ASC']] },
      ],
      order: [['updatedAt', 'DESC']],
      limit: 100,
    });

    const filtered =
      user.role === 'admin'
        ? rows
        : rows.filter((r) => isFacultyLeaderAuthorizedForFaculty(leaderRoles, r.studentFaculty));

    return res.json({
      success: true,
      faculties: leaderRoles.map((l) => l.facultyName),
      total: filtered.length,
      data: filtered.map((r) => enrichRequestPayload(r, r.service)),
    });
  } catch (error) {
    console.error('❌ [OneStop] GET /faculty/requests error:', error.message);
    return res.status(500).json({ success: false, message: 'Không thể tải danh sách hồ sơ của Khoa!' });
  }
});

/**
 * POST /api/services/faculty/requests/:requestId/sign
 * Ban Chủ nhiệm Khoa ký duyệt (hoặc từ chối) -> gắn đủ 3 chữ ký vào đơn & chuyển Cán bộ phòng ban phụ trách
 */
router.post('/faculty/requests/:requestId/sign', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    if (!['lecturer', 'inspector', 'admin'].includes(user.role)) {
      return res.status(403).json({ success: false, message: 'Chức năng chỉ dành cho Ban Chủ nhiệm Khoa!' });
    }

    const leaderRoles = await FacultyLeader.findAll({
      where: {
        isActive: true,
        [Op.or]: [
          { leaderUserId: user.id },
          { leaderUsername: { [Op.iLike]: String(user.username || '') } },
        ],
      },
    });
    if (user.role !== 'admin' && leaderRoles.length === 0) {
      return res.status(403).json({
        success: false,
        message: 'Tài khoản chưa được phân quyền Ban Chủ nhiệm Khoa!',
      });
    }

    const requestRow = await ServiceRequest.findByPk(req.params.requestId, {
      include: [{ model: ServiceCatalog, as: 'service' }],
    });
    if (!requestRow) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ!' });
    }
    if (requestRow.status !== 'pending_faculty') {
      return res.status(400).json({
        success: false,
        message: `Hồ sơ hiện không ở trạng thái chờ Ban Chủ nhiệm Khoa ký (${requestRow.status})!`,
      });
    }
    if (user.role !== 'admin' && !isFacultyLeaderAuthorizedForFaculty(leaderRoles, requestRow.studentFaculty)) {
      return res.status(403).json({
        success: false,
        message: 'Bạn không có thẩm quyền ký duyệt hồ sơ thuộc Khoa khác!',
      });
    }

    const approved = req.body?.approved !== false;
    const note = String(req.body?.note || req.body?.facultyNote || '').trim();
    let facSigUrl = '';
    let facSigDataUri = '';

    if (approved) {
      const inlineSig = String(req.body?.signatureBase64 || '').trim();
      if (inlineSig) {
        const uploaded = saveBase64Upload({ base64Data: inlineSig, subFolder: 'signatures', maxBytes: 2 * 1024 * 1024 });
        facSigUrl = uploaded.fileUrl;
        facSigDataUri = inlineSig.startsWith('data:image/') ? inlineSig : uploaded.fileUrl;
      } else {
        const savedSig = await UserSignature.findOne({ where: { userId: user.id, isActive: true } });
        if (!savedSig) {
          return res.status(400).json({
            success: false,
            message: 'Thầy/Cô chưa tạo chữ ký điện tử trong Hồ sơ! Vui lòng lưu chữ ký trước khi phê duyệt.',
          });
        }
        facSigUrl = savedSig.signatureUrl;
        facSigDataUri = savedSig.signatureDataUri || savedSig.signatureUrl;
      }
    }

    const prevStatus = requestRow.status;
    const nextStatus = computeNextStatusAfterFacultySign({
      totalFee: requestRow.feeAmount,
      approved,
    });
    const leaderName = user.fullName || user.username;

    requestRow.status = nextStatus;
    requestRow.facultyNote = note || (approved ? 'Ban Chủ nhiệm Khoa nhất trí phê duyệt' : 'Từ chối phê duyệt');
    if (approved) {
      requestRow.facultySignatureUrl = facSigUrl;
      requestRow.facultySignedBy = leaderName;
      requestRow.facultySignedAt = new Date();
    }

    // Sinh lại bản đơn điện tử đã nhúng đầy đủ chữ ký SV + GVCN + BCN Khoa
    try {
      const studentSig = requestRow.studentUserId
        ? await UserSignature.findOne({ where: { userId: requestRow.studentUserId, isActive: true } })
        : null;
      const formArtifact = saveSignedApplicationForm({
        request: requestRow,
        service: requestRow.service,
        signatures: {
          student: studentSig?.signatureDataUri || requestRow.studentSignatureUrl,
          gvcn: requestRow.gvcnSignatureUrl,
          faculty: facSigDataUri || facSigUrl,
        },
      });
      requestRow.signedFormPdfUrl = formArtifact.fileUrl;
    } catch (_e) {}

    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: user.id,
      actorName: `BCN Khoa - ${leaderName}`,
      actorRole: 'staff',
      fromStatus: prevStatus,
      toStatus: nextStatus,
      action: approved ? 'FACULTY_SIGNED' : 'FACULTY_REJECTED',
      note: approved
        ? `[BCN Khoa đã ký phê duyệt] ${note || 'Chuyển phòng ban phụ trách xử lý'}`
        : `[BCN Khoa từ chối] ${note || 'Không đạt yêu cầu'}`,
    });

    if (nextStatus === 'submitted') {
      await notifyDepartmentStaffForRequest(requestRow, requestRow.service);
    }
    await notifyStudentStatusUpdate(requestRow, {
      title: approved
        ? `✅ Ban Chủ nhiệm Khoa đã ký duyệt #${requestRow.requestCode}`
        : `❌ Ban Chủ nhiệm Khoa từ chối hồ sơ #${requestRow.requestCode}`,
      body: approved
        ? `Ban Chủ nhiệm Khoa (${leaderName}) đã ký phê duyệt đơn "${requestRow.serviceName}" và chuyển tới Phòng Đào tạo / đơn vị chuyên môn giải quyết.`
        : `Ban Chủ nhiệm Khoa (${leaderName}) đã từ chối đơn "${requestRow.serviceName}". Lý do: ${requestRow.facultyNote}`,
    });

    return res.json({
      success: true,
      message: approved
        ? 'Ban Chủ nhiệm Khoa đã ký duyệt và chuyển hồ sơ tới Cán bộ phòng ban phụ trách!'
        : 'Đã từ chối hồ sơ và gửi thông báo tới sinh viên!',
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] POST /faculty/requests/:requestId/sign error:', error.message);
    return res.status(500).json({ success: false, message: 'Lỗi xử lý ký duyệt Ban Chủ nhiệm Khoa!' });
  }
});

/**
 * GET /api/services/staff/requests
 * Danh sách hồ sơ cần xử lý dành cho Cán bộ chuyên viên / Quản trị viên
 */
router.get('/staff/requests', staffOrAdminGuard, async (req, res) => {
  try {
    // Quét nhanh trạng thái SLA để đảm bảo cờ isOverdue chính xác theo thời gian thực
    await scanOneStopSla();

    const andConditions = [];
    // Nếu là Chuyên viên phòng ban (không phải Admin toàn trường), chỉ lọc đúng các thủ tục được giao phụ trách
    if (Array.isArray(req.staffAllowedServiceIds)) {
      const staffOr = [];
      if (req.staffAllowedServiceIds.length > 0) {
        staffOr.push({ serviceId: { [Op.in]: req.staffAllowedServiceIds } });
      }
      if (req.user?.id) {
        staffOr.push({ assignedTo: req.user.id });
      }
      andConditions.push({ [Op.or]: staffOr });
    }

    if (req.query.status) {
      andConditions.push({ status: String(req.query.status).trim() });
    }
    if (req.query.department) {
      andConditions.push({ assignedDepartment: String(req.query.department).trim() });
    }
    if (req.query.overdue === 'true' || req.query.overdue === '1') {
      andConditions.push({ isOverdue: true });
    }
    if (req.query.paymentStatus) {
      andConditions.push({ paymentStatus: String(req.query.paymentStatus).trim() });
    }
    if (req.query.search) {
      const q = `%${String(req.query.search).trim()}%`;
      andConditions.push({
        [Op.or]: [
          { requestCode: { [Op.iLike]: q } },
          { studentFullName: { [Op.iLike]: q } },
          { studentUsername: { [Op.iLike]: q } },
          { serviceName: { [Op.iLike]: q } },
        ],
      });
    }

    const where = andConditions.length > 0 ? { [Op.and]: andConditions } : {};

    const rows = await ServiceRequest.findAll({
      where,
      include: [
        { model: ServiceCatalog, as: 'service' },
        {
          model: ServiceRequestLog,
          as: 'logs',
          separate: true,
          order: [['createdAt', 'ASC']],
        },
      ],
      order: [
        ['isOverdue', 'DESC'],
        ['deadlineAt', 'ASC'],
        ['createdAt', 'DESC'],
      ],
      limit: Math.min(200, Math.max(10, parseInt(req.query.limit, 10) || 100)),
    });

    const data = rows.map((r) => enrichRequestPayload(r, r.service));

    const stats = {
      total: data.length,
      pendingPayment: data.filter((r) => r.status === 'pending_payment').length,
      paymentReview: data.filter((r) => r.status === 'payment_review').length,
      submitted: data.filter((r) => r.status === 'submitted').length,
      processing: data.filter((r) => r.status === 'processing').length,
      readyForPickup: data.filter((r) => r.status === 'ready_for_pickup').length,
      completed: data.filter((r) => r.status === 'completed').length,
      overdue: data.filter((r) => r.isOverdue || r.slaStatus?.isOverdue).length,
      unexplainedOverdue: data.filter(
        (r) => (r.isOverdue || r.slaStatus?.isOverdue) && !r.overdueReason
      ).length,
    };

    return res.json({
      success: true,
      stats,
      data,
    });
  } catch (error) {
    console.error('❌ [OneStop] GET /staff/requests error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi tải danh sách hồ sơ cho cán bộ!',
    });
  }
});

/**
 * POST /api/services/staff/requests/:id/confirm-payment
 * Cán bộ xác nhận biên lai nộp lệ phí hợp lệ -> Chuyển sang submitted / processing & tính lại SLA từ thời điểm duyệt phí
 */
router.post('/staff/requests/:id/confirm-payment', staffOrAdminGuard, async (req, res) => {
  try {
    const requestRow = await ServiceRequest.findByPk(req.params.id, {
      include: [{ model: ServiceCatalog, as: 'service' }],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ!',
      });
    }

    const prevStatus = requestRow.status;
    const now = new Date();
    const slaHours = requestRow.service?.slaHours || 24;

    requestRow.paymentStatus = 'confirmed';
    requestRow.paymentConfirmedAt = now;
    requestRow.paymentConfirmedBy = req.staffActor.id;
    requestRow.status = 'processing';
    // Tính lại SLA kể từ lúc xác nhận biên lai hợp lệ
    requestRow.deadlineAt = calculateBusinessDeadline(now, slaHours);
    requestRow.isOverdue = false;
    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: req.staffActor.id,
      actorName: req.staffActor.fullName,
      actorRole: req.staffActor.role,
      fromStatus: prevStatus,
      toStatus: 'processing',
      action: 'CONFIRM_PAYMENT',
      note: req.body?.note || 'Đã đối soát biên lai hợp lệ. Chuyển hồ sơ sang Đang xử lý.',
    });

    await notifyStudentStatusUpdate(requestRow, {
      title: `✅ Đã xác nhận lệ phí hồ sơ #${requestRow.requestCode}`,
      body: `Biên lai nộp lệ phí thủ tục "${requestRow.serviceName}" đã được xác nhận hợp lệ. Hồ sơ của bạn đang được xử lý.`,
    });

    return res.json({
      success: true,
      message: 'Đã xác nhận lệ phí hợp lệ và chuyển hồ sơ sang Đang xử lý!',
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] POST /confirm-payment error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi xác nhận lệ phí!',
    });
  }
});

/**
 * POST /api/services/staff/requests/:id/reject-payment
 * Từ chối biên lai chuyển khoản (ảnh mờ, sai số tiền...) -> Yêu cầu SV tải lại
 */
router.post('/staff/requests/:id/reject-payment', staffOrAdminGuard, async (req, res) => {
  try {
    const requestRow = await ServiceRequest.findByPk(req.params.id, {
      include: [{ model: ServiceCatalog, as: 'service' }],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ!',
      });
    }

    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập lý do từ chối biên lai để sinh viên biết và tải lại!',
      });
    }

    const prevStatus = requestRow.status;
    requestRow.paymentStatus = 'rejected';
    requestRow.status = 'pending_payment';
    requestRow.staffNote = reason;
    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: req.staffActor.id,
      actorName: req.staffActor.fullName,
      actorRole: req.staffActor.role,
      fromStatus: prevStatus,
      toStatus: 'pending_payment',
      action: 'REJECT_PAYMENT',
      note: `Từ chối biên lai: ${reason}`,
    });

    await notifyStudentStatusUpdate(requestRow, {
      title: `⚠️ Yêu cầu tải lại biên lai #${requestRow.requestCode}`,
      body: `Biên lai lệ phí hồ sơ "${requestRow.serviceName}" chưa hợp lệ: ${reason}. Vui lòng kiểm tra và tải lại biên lai trên ứng dụng.`,
    });

    return res.json({
      success: true,
      message: 'Đã yêu cầu sinh viên tải lại biên lai thanh toán!',
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] POST /reject-payment error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi từ chối biên lai!',
    });
  }
});

/**
 * POST /api/services/staff/requests/:id/explain-overdue
 * Cán bộ nhập Giải trình nguyên nhân quá hạn SLA (Bắt buộc đối với hồ sơ quá hạn trước khi đóng/duyệt)
 */
router.post('/staff/requests/:id/explain-overdue', staffOrAdminGuard, async (req, res) => {
  try {
    const requestRow = await ServiceRequest.findByPk(req.params.id, {
      include: [{ model: ServiceCatalog, as: 'service' }],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ!',
      });
    }

    const { overdueReasonCategory = 'other', overdueReason = '' } = req.body || {};
    if (!String(overdueReason).trim()) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập nội dung giải trình chi tiết nguyên nhân quá hạn SLA!',
      });
    }

    requestRow.isOverdue = true;
    requestRow.overdueReasonCategory = String(overdueReasonCategory).trim();
    requestRow.overdueReason = String(overdueReason).trim();
    requestRow.overdueExplainedAt = new Date();
    requestRow.overdueExplainedBy = req.staffActor.id;
    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: req.staffActor.id,
      actorName: req.staffActor.fullName,
      actorRole: req.staffActor.role,
      fromStatus: requestRow.status,
      toStatus: requestRow.status,
      action: 'EXPLAIN_OVERDUE',
      note: `[Giải trình quá hạn - ${requestRow.overdueReasonCategory}]: ${requestRow.overdueReason}`,
    });

    await notifyOverdueExplanationSubmitted(
      requestRow,
      requestRow.service,
      req.staffActor.fullName
    );

    return res.json({
      success: true,
      message: 'Đã lưu nội dung giải trình quá hạn SLA và báo cáo Lãnh đạo phụ trách!',
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] POST /explain-overdue error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi lưu giải trình quá hạn!',
    });
  }
});

/**
 * PATCH /api/services/staff/requests/:id/process
 * Cán bộ xử lý hồ sơ:
 *  - Chuyển sang processing / need_more_info / ready_for_pickup / completed / rejected
 *  - RÀNG BUỘC QUAN TRỌNG: Nếu hồ sơ đã quá hạn SLA (isOverdue) mà chưa có overdueReason -> Chặn hoàn tất/trả kết quả cho tới khi giải trình!
 */
router.patch('/staff/requests/:id/process', staffOrAdminGuard, async (req, res) => {
  try {
    const requestRow = await ServiceRequest.findByPk(req.params.id, {
      include: [{ model: ServiceCatalog, as: 'service' }],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ!',
      });
    }

    const {
      status: targetStatus,
      staffNote = '',
      trayLocation = '',
      postalTrackingNumber = '',
      resultPdfBase64 = '',
      overdueReasonCategory = '',
      overdueReason = '',
    } = req.body || {};

    const validStatuses = [
      'submitted',
      'processing',
      'need_more_info',
      'ready_for_pickup',
      'completed',
      'rejected',
    ];
    if (!validStatuses.includes(targetStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Trạng thái chuyển tiếp không hợp lệ!',
      });
    }

    // Cập nhật đánh giá SLA tức thời
    const liveSla = evaluateSlaStatus(requestRow);
    const isCurrentlyOverdue = Boolean(requestRow.isOverdue || liveSla.isOverdue);
    if (isCurrentlyOverdue && !requestRow.isOverdue) {
      requestRow.isOverdue = true;
    }

    // Cho phép gửi kèm giải trình ngay trong payload nếu đang quá hạn
    if (overdueReason && String(overdueReason).trim()) {
      requestRow.overdueReasonCategory = String(overdueReasonCategory || 'other').trim();
      requestRow.overdueReason = String(overdueReason).trim();
      requestRow.overdueExplainedAt = new Date();
      requestRow.overdueExplainedBy = req.staffActor.id;
    }

    // RÀNG BUỘC KỶ LUẬT SLA: Hồ sơ đã quá hạn bắt buộc phải có giải trình trước khi duyệt trả kết quả / hoàn tất
    if (
      isCurrentlyOverdue &&
      ['ready_for_pickup', 'completed'].includes(targetStatus) &&
      !String(requestRow.overdueReason || '').trim()
    ) {
      return res.status(422).json({
        success: false,
        code: 'OVERDUE_EXPLANATION_REQUIRED',
        message:
          'Hồ sơ này đã quá hạn cam kết SLA! Cán bộ bắt buộc phải nhập "Giải trình nguyên nhân quá hạn" trước khi phê duyệt hoặc trả kết quả.',
      });
    }

    if (['need_more_info', 'rejected'].includes(targetStatus) && !String(staffNote).trim()) {
      return res.status(400).json({
        success: false,
        message:
          targetStatus === 'need_more_info'
            ? 'Vui lòng ghi rõ nội dung yêu cầu sinh viên bổ sung hồ sơ!'
            : 'Vui lòng ghi rõ lý do từ chối hồ sơ!',
      });
    }

    const prevStatus = requestRow.status;
    requestRow.status = targetStatus;
    if (staffNote !== undefined) {
      requestRow.staffNote = String(staffNote).trim();
    }
    if (trayLocation) {
      requestRow.trayLocation = String(trayLocation).trim();
    } else if (
      requestRow.deliveryMethod === 'office_pickup' &&
      ['ready_for_pickup', 'completed'].includes(targetStatus) &&
      !requestRow.trayLocation &&
      requestRow.service?.pickupLocation
    ) {
      requestRow.trayLocation = String(requestRow.service.pickupLocation).trim();
    }
    if (postalTrackingNumber) {
      requestRow.postalTrackingNumber = String(postalTrackingNumber).trim();
    }

    // Nếu trả kết quả hoặc hoàn tất -> Sinh mã QR xác thực văn bản, mã QR nhận giấy và file PDF điện tử
    if (['ready_for_pickup', 'completed'].includes(targetStatus)) {
      if (!requestRow.verifyQrCode) {
        requestRow.verifyQrCode = generateVerifyQrCode();
      }
      if (
        requestRow.deliveryMethod === 'office_pickup' &&
        !requestRow.pickupQrCode
      ) {
        requestRow.pickupQrCode = generatePickupQrCode(requestRow.requestCode);
      }

      if (resultPdfBase64) {
        const uploadedPdf = saveBase64Upload({
          base64Data: resultPdfBase64,
          subFolder: 'results',
        });
        requestRow.resultPdfUrl = uploadedPdf.fileUrl;
      } else if (!requestRow.resultPdfUrl) {
        const baseUrl =
          process.env.PUBLIC_BASE_URL ||
          `${req.protocol}://${req.get('host') || 'scheduler.tuaf.edu.vn'}`;
        const generated = generateSimpleCertificatePdf({
          requestCode: requestRow.requestCode,
          verifyQrCode: requestRow.verifyQrCode,
          serviceName: requestRow.serviceName,
          studentFullName: requestRow.studentFullName,
          studentUsername: requestRow.studentUsername || requestRow.nationalId,
          studentClass: requestRow.studentClass,
          department: requestRow.assignedDepartment,
          issuedAt: new Date(),
          staffNote: requestRow.staffNote,
          baseUrl,
        });
        requestRow.resultPdfUrl = generated.fileUrl;
      }
    }

    if (targetStatus === 'completed') {
      requestRow.completedAt = new Date();
    }

    if (['completed', 'ready_for_pickup', 'rejected'].includes(targetStatus)) {
      if (req.staffActor?.fullName) {
        requestRow.assignedStaffName = req.staffActor.fullName;
      }
      try {
        const studentSig = requestRow.studentUserId
          ? await UserSignature.findOne({ where: { userId: requestRow.studentUserId, isActive: true } })
          : null;
        const formArtifact = saveSignedApplicationForm({
          request: requestRow,
          service: requestRow.service,
          signatures: {
            student: studentSig?.signatureDataUri || requestRow.studentSignatureUrl,
            gvcn: requestRow.gvcnSignatureUrl,
            faculty: requestRow.facultySignatureUrl,
          },
        });
        requestRow.signedFormPdfUrl = formArtifact.fileUrl;
      } catch (_e) {}
    }

    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: req.staffActor.id,
      actorName: req.staffActor.fullName,
      actorRole: req.staffActor.role,
      fromStatus: prevStatus,
      toStatus: targetStatus,
      action: `PROCESS_${targetStatus.toUpperCase()}`,
      note:
        requestRow.staffNote ||
        `Cập nhật trạng thái hồ sơ sang "${targetStatus}"`,
    });

    // Gửi thông báo Push + Email cho Sinh viên / Cựu sinh viên
    const statusNotifications = {
      processing: {
        title: `⏳ Hồ sơ #${requestRow.requestCode} đang được xử lý`,
        body: `Bộ phận ${requestRow.assignedDepartment} đã tiếp nhận và đang xử lý thủ tục "${requestRow.serviceName}" của bạn.`,
      },
      need_more_info: {
        title: `📝 Cần bổ sung hồ sơ #${requestRow.requestCode}`,
        body: `Cán bộ thụ lý yêu cầu bổ sung thông tin cho thủ tục "${requestRow.serviceName}": ${requestRow.staffNote}`,
      },
      ready_for_pickup: {
        title: `🎉 Hồ sơ #${requestRow.requestCode} đã sẵn sàng nhận kết quả!`,
        body:
          requestRow.deliveryMethod === 'office_pickup'
            ? `Giấy tờ "${requestRow.serviceName}" đã hoàn tất${
                requestRow.trayLocation || requestRow.service?.pickupLocation
                  ? ` (Nơi nhận: ${requestRow.trayLocation || requestRow.service?.pickupLocation})`
                  : ''
              }. Vui lòng mang mã QR trên App tới nhận kết quả.`
            : `Kết quả thủ tục "${requestRow.serviceName}" đã sẵn sàng!`,
      },
      completed: {
        title: `✅ Hoàn tất thủ tục #${requestRow.requestCode}`,
        body:
          requestRow.deliveryMethod === 'postal_delivery' && requestRow.postalTrackingNumber
            ? `Thủ tục "${requestRow.serviceName}" đã hoàn tất và gửi chuyển phát qua Bưu điện (Mã vận đơn: ${requestRow.postalTrackingNumber}).`
            : `Thủ tục "${requestRow.serviceName}" đã hoàn tất! Bạn có thể tải bản PDF điện tử kèm mã QR xác thực ngay trên ứng dụng.`,
      },
      rejected: {
        title: `❌ Hồ sơ #${requestRow.requestCode} bị từ chối`,
        body: `Yêu cầu "${requestRow.serviceName}" không được phê duyệt. Lý do: ${requestRow.staffNote}`,
      },
    };

    if (statusNotifications[targetStatus]) {
      await notifyStudentStatusUpdate(requestRow, statusNotifications[targetStatus]);
    }

    return res.json({
      success: true,
      message: 'Đã cập nhật tiến độ xử lý hồ sơ thành công!',
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] PATCH /process error:', error.message);
    return res.status(400).json({
      success: false,
      message: error.message || 'Lỗi xử lý hồ sơ Một cửa!',
    });
  }
});

/**
 * POST /api/services/staff/requests/:id/handover
 * Quét mã QR của sinh viên tại quầy để bàn giao bản giấy -> Chuyển sang completed
 * Cũng hỗ trợ bàn giao nhanh bằng pickupQrCode mà không cần biết trước :id (nếu :id === 'scan')
 */
router.post('/staff/requests/:id/handover', staffOrAdminGuard, async (req, res) => {
  try {
    const { pickupQrCode = '', note = '' } = req.body || {};
    let requestRow = null;

    if (req.params.id === 'scan' || req.params.id === 'by-qr') {
      const code = String(pickupQrCode).trim();
      if (!code) {
        return res.status(400).json({
          success: false,
          message: 'Vui lòng cung cấp mã QR nhận kết quả hoặc Mã hồ sơ!',
        });
      }
      requestRow = await ServiceRequest.findOne({
        where: {
          [Op.or]: [{ pickupQrCode: code }, { requestCode: code.toUpperCase() }],
        },
        include: [{ model: ServiceCatalog, as: 'service' }],
      });
    } else {
      requestRow = await ServiceRequest.findByPk(req.params.id, {
        include: [{ model: ServiceCatalog, as: 'service' }],
      });
    }

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ khớp với mã QR bàn giao!',
      });
    }

    // Kiểm tra kỷ luật giải trình nếu quá hạn
    const liveSla = evaluateSlaStatus(requestRow);
    if ((requestRow.isOverdue || liveSla.isOverdue) && !String(requestRow.overdueReason || '').trim()) {
      return res.status(422).json({
        success: false,
        code: 'OVERDUE_EXPLANATION_REQUIRED',
        message: 'Hồ sơ quá hạn SLA chưa có giải trình. Vui lòng nhập giải trình trước khi bàn giao!',
      });
    }

    const prevStatus = requestRow.status;
    requestRow.status = 'completed';
    requestRow.completedAt = new Date();
    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: req.staffActor.id,
      actorName: req.staffActor.fullName,
      actorRole: req.staffActor.role,
      fromStatus: prevStatus,
      toStatus: 'completed',
      action: 'HANDOVER_PAPER',
      note: note || `Đã quét QR và bàn giao bản giấy trực tiếp cho sinh viên (${requestRow.studentFullName}).`,
    });

    await notifyStudentStatusUpdate(requestRow, {
      title: `🤝 Đã bàn giao bản giấy hồ sơ #${requestRow.requestCode}`,
      body: `Bạn đã nhận bản giấy thủ tục "${requestRow.serviceName}"${
        requestRow.trayLocation || requestRow.service?.pickupLocation
          ? ` tại ${requestRow.trayLocation || requestRow.service?.pickupLocation}`
          : ''
      }. Hãy dành 10 giây đánh giá chất lượng phục vụ nhé!`,
    });

    return res.json({
      success: true,
      message: `Đã xác nhận bàn giao bản giấy hồ sơ #${requestRow.requestCode} thành công!`,
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStop] POST /handover error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi xác nhận bàn giao bản giấy!',
    });
  }
});

// ============================================================================
// 3. ADMIN PORTAL ENDPOINTS (/api/admin/services/*)
// ============================================================================
adminRouter.use(adminLocalGuard);

/**
 * GET /api/admin/services
 * Lấy toàn bộ danh mục thủ tục (cả đang bật và đang tắt)
 */
adminRouter.get('/', async (_req, res) => {
  try {
    const services = await ServiceCatalog.findAll({
      order: [
        ['displayOrder', 'ASC'],
        ['id', 'ASC'],
      ],
    });
    return res.json({
      success: true,
      data: services.map(normalizeServicePayload),
    });
  } catch (error) {
    console.error('❌ [OneStopAdmin] GET / error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi tải danh mục thủ tục Một cửa!',
    });
  }
});

/**
 * GET /api/admin/services/overview
 * Dashboard Giám sát SLA, thống kê theo phòng ban, hồ sơ quá hạn & đánh giá sao
 */
adminRouter.get('/overview', async (_req, res) => {
  try {
    await scanOneStopSla();

    const allRequests = await ServiceRequest.findAll({
      include: [{ model: ServiceCatalog, as: 'service' }],
      order: [['createdAt', 'DESC']],
    });

    const totalRequests = allRequests.length;
    const completedRequests = allRequests.filter((r) => r.status === 'completed');
    const overdueRequests = allRequests.filter((r) => r.isOverdue);
    const unexplainedOverdue = overdueRequests.filter((r) => !r.overdueReason);
    const pendingPaymentReview = allRequests.filter((r) => r.status === 'payment_review');

    const ratedRequests = allRequests.filter((r) => Number(r.rating) > 0);
    const avgRating =
      ratedRequests.length > 0
        ? Number(
            (
              ratedRequests.reduce((sum, r) => sum + Number(r.rating || 0), 0) /
              ratedRequests.length
            ).toFixed(2)
          )
        : 0;

    const onTimeCompleted = completedRequests.filter((r) => !r.isOverdue).length;
    const onTimeRate =
      completedRequests.length > 0
        ? Math.round((onTimeCompleted / completedRequests.length) * 100)
        : 100;

    // Thống kê theo Phòng ban
    const byDepartmentMap = {};
    for (const reqItem of allRequests) {
      const dept = reqItem.assignedDepartment || 'Khác';
      if (!byDepartmentMap[dept]) {
        byDepartmentMap[dept] = {
          department: dept,
          total: 0,
          completed: 0,
          processing: 0,
          overdue: 0,
          unexplainedOverdue: 0,
        };
      }
      byDepartmentMap[dept].total += 1;
      if (reqItem.status === 'completed') byDepartmentMap[dept].completed += 1;
      if (['submitted', 'processing', 'payment_review', 'ready_for_pickup'].includes(reqItem.status)) {
        byDepartmentMap[dept].processing += 1;
      }
      if (reqItem.isOverdue) {
        byDepartmentMap[dept].overdue += 1;
        if (!reqItem.overdueReason) {
          byDepartmentMap[dept].unexplainedOverdue += 1;
        }
      }
    }

    return res.json({
      success: true,
      summary: {
        totalRequests,
        completedCount: completedRequests.length,
        overdueCount: overdueRequests.length,
        unexplainedOverdueCount: unexplainedOverdue.length,
        pendingPaymentReviewCount: pendingPaymentReview.length,
        onTimeRate,
        avgRating,
        ratedCount: ratedRequests.length,
      },
      byDepartment: Object.values(byDepartmentMap),
      overdueList: overdueRequests.slice(0, 50).map((r) => enrichRequestPayload(r, r.service)),
    });
  } catch (error) {
    console.error('❌ [OneStopAdmin] GET /overview error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi tải dữ liệu tổng quan Một cửa!',
    });
  }
});

/**
 * POST /api/admin/services
 * Thêm mới một thủ tục hành chính động
 */
adminRouter.post('/', async (req, res) => {
  try {
    const payload = req.body || {};
    const code = String(payload.code || '')
      .trim()
      .toUpperCase();
    const name = String(payload.name || '').trim();
    const department = String(payload.department || '').trim();

    if (!code || !name || !department) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập đầy đủ Mã thủ tục (code), Tên thủ tục và Phòng ban phụ trách!',
      });
    }

    const existing = await ServiceCatalog.findOne({ where: { code } });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: `Mã thủ tục "${code}" đã tồn tại!`,
      });
    }

    // Tự động liên kết assigneeUserId nếu Admin truyền vào assigneeUsername đã có trong bảng Users
    let resolvedAssigneeUserId = payload.assigneeUserId || null;
    const rawAssigneeUsername = String(payload.assigneeUsername || '').trim();
    if (!resolvedAssigneeUserId && rawAssigneeUsername) {
      const firstUname = parseAssigneeUsernames(rawAssigneeUsername)[0];
      if (firstUname) {
        const matchedUser = await User.findOne({
          where: { username: { [Op.iLike]: firstUname } },
        });
        if (matchedUser) resolvedAssigneeUserId = matchedUser.id;
      }
    }

    const created = await ServiceCatalog.create({
      code,
      name,
      department,
      description: payload.description || '',
      icon: payload.icon || 'file-document-outline',
      displayOrder: parseInt(payload.displayOrder, 10) || 10,
      slaHours: Math.max(1, parseInt(payload.slaHours, 10) || 24),
      assigneeUsername: rawAssigneeUsername || '',
      assigneeName: payload.assigneeName || null,
      assigneeEmail: payload.assigneeEmail || null,
      assigneePhone: payload.assigneePhone || null,
      assigneeUserId: resolvedAssigneeUserId,
      leaderName: payload.leaderName || null,
      leaderEmail: payload.leaderEmail || null,
      isPaid: Boolean(payload.isPaid),
      feeAmount: Math.max(0, parseInt(payload.feeAmount, 10) || 0),
      postalFeeAmount: Math.max(0, parseInt(payload.postalFeeAmount, 10) || 0),
      bankAccountInfo: payload.bankAccountInfo || null,
      deliveryOptions: Array.isArray(payload.deliveryOptions)
        ? payload.deliveryOptions.map(normalizeDeliveryKey)
        : ['digital_pdf', 'office_pickup'],
      pickupLocation: String(payload.pickupLocation || '').trim(),
      formSchema: Array.isArray(payload.formSchema)
        ? payload.formSchema.map((f) =>
            f && typeof f === 'object'
              ? { ...f, name: f.name || f.key, key: f.key || f.name }
              : f
          )
        : [],
      requiresAttachment: isAttachmentRequired(payload.requiresAttachment)
        ? 'required'
        : payload.requiresAttachment === 'optional'
        ? 'optional'
        : 'none',
      attachmentGuide: payload.attachmentGuide || null,
      allowAlumni: Boolean(payload.allowAlumni),
      isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : true,
    });

    return res.status(201).json({
      success: true,
      message: `Đã tạo thủ tục "${created.name}" thành công!`,
      data: created,
    });
  } catch (error) {
    console.error('❌ [OneStopAdmin] POST / error:', error.message);
    return res.status(400).json({
      success: false,
      message: error.message || 'Lỗi tạo mới thủ tục!',
    });
  }
});

/**
 * PUT /api/admin/services/:id
 * Cập nhật cấu hình thủ tục (SLA, cán bộ phụ trách, lệ phí, formSchema...)
 */
adminRouter.put('/:id', async (req, res) => {
  try {
    const service = await ServiceCatalog.findByPk(req.params.id);
    if (!service) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy thủ tục cần cập nhật!',
      });
    }

    const up = req.body || {};
    const editableFields = [
      'name',
      'department',
      'description',
      'icon',
      'displayOrder',
      'slaHours',
      'assigneeUsername',
      'assigneeName',
      'assigneeEmail',
      'assigneePhone',
      'assigneeUserId',
      'leaderName',
      'leaderEmail',
      'isPaid',
      'feeAmount',
      'postalFeeAmount',
      'bankAccountInfo',
      'deliveryOptions',
      'pickupLocation',
      'formSchema',
      'requiresAttachment',
      'attachmentGuide',
      'allowAlumni',
      'isActive',
    ];

    for (const key of editableFields) {
      if (up[key] !== undefined) {
        if (key === 'requiresAttachment') {
          service[key] = isAttachmentRequired(up[key])
            ? 'required'
            : up[key] === 'optional'
            ? 'optional'
            : 'none';
        } else if (key === 'deliveryOptions' && Array.isArray(up[key])) {
          service[key] = up[key].map(normalizeDeliveryKey);
        } else if (key === 'formSchema' && Array.isArray(up[key])) {
          service[key] = up[key].map((f) =>
            f && typeof f === 'object'
              ? { ...f, name: f.name || f.key, key: f.key || f.name }
              : f
          );
        } else {
          service[key] = up[key];
        }
      }
    }

    // Tự động đồng bộ assigneeUserId từ assigneeUsername nếu có trong bảng Users
    if (up.assigneeUsername !== undefined) {
      const firstUname = parseAssigneeUsernames(up.assigneeUsername)[0];
      if (firstUname) {
        const matchedUser = await User.findOne({
          where: { username: { [Op.iLike]: firstUname } },
        });
        service.assigneeUserId = matchedUser ? matchedUser.id : null;
      } else {
        service.assigneeUserId = null;
      }
    }

    await service.save();
    return res.json({
      success: true,
      message: `Đã cập nhật cấu hình thủ tục "${service.name}"!`,
      data: service,
    });
  } catch (error) {
    console.error('❌ [OneStopAdmin] PUT /:id error:', error.message);
    return res.status(400).json({
      success: false,
      message: error.message || 'Lỗi cập nhật cấu hình thủ tục!',
    });
  }
});

/**
 * PATCH /api/admin/services/:id/toggle
 * Bật / Tắt nhanh một thủ tục trên App Sinh viên
 */
adminRouter.patch('/:id/toggle', async (req, res) => {
  try {
    const service = await ServiceCatalog.findByPk(req.params.id);
    if (!service) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy thủ tục!',
      });
    }

    service.isActive =
      req.body?.isActive !== undefined ? Boolean(req.body.isActive) : !service.isActive;
    await service.save();

    return res.json({
      success: true,
      message: service.isActive
        ? `Đã MỞ tiếp nhận thủ tục "${service.name}" trên App!`
        : `Đã TẠM ĐÓNG thủ tục "${service.name}"!`,
      data: service,
    });
  } catch (error) {
    console.error('❌ [OneStopAdmin] PATCH /:id/toggle error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi bật/tắt trạng thái thủ tục!',
    });
  }
});

/**
 * DELETE /api/admin/services/:id
 * Xóa thủ tục (Nếu đã có hồ sơ phát sinh thì chuyển sang tạm ngưng để bảo toàn lịch sử)
 */
adminRouter.delete('/:id', async (req, res) => {
  try {
    const service = await ServiceCatalog.findByPk(req.params.id);
    if (!service) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy thủ tục!',
      });
    }

    const count = await ServiceRequest.count({ where: { serviceId: service.id } });
    if (count > 0) {
      service.isActive = false;
      await service.save();
      return res.json({
        success: true,
        softDeleted: true,
        message: `Thủ tục "${service.name}" đã có ${count} hồ sơ lịch sử nên được chuyển sang trạng thái Tạm đóng để bảo toàn dữ liệu!`,
        data: service,
      });
    }

    await service.destroy();
    return res.json({
      success: true,
      message: 'Đã xóa thủ tục khỏi danh mục!',
    });
  } catch (error) {
    console.error('❌ [OneStopAdmin] DELETE /:id error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi xóa thủ tục!',
    });
  }
});

/**
 * POST /api/admin/services/requests/:id/directive
 * Lãnh đạo phê duyệt giải trình quá hạn / ghi ý kiến chỉ đạo đôn đốc
 */
adminRouter.post('/requests/:id/directive', async (req, res) => {
  try {
    const requestRow = await ServiceRequest.findByPk(req.params.id, {
      include: [{ model: ServiceCatalog, as: 'service' }],
    });

    if (!requestRow) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ!',
      });
    }

    const directive = String(req.body?.leaderDirective || '').trim();
    if (!directive) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập nội dung chỉ đạo của Lãnh đạo!',
      });
    }

    requestRow.leaderDirective = directive;
    await requestRow.save();

    await ServiceRequestLog.create({
      requestId: requestRow.id,
      actorId: null,
      actorName: req.body?.leaderName || 'Lãnh đạo / Ban Giám hiệu',
      actorRole: 'admin',
      fromStatus: requestRow.status,
      toStatus: requestRow.status,
      action: 'LEADER_DIRECTIVE',
      note: `Ý kiến chỉ đạo Lãnh đạo: ${directive}`,
    });

    return res.json({
      success: true,
      message: 'Đã ghi nhận ý kiến chỉ đạo của Lãnh đạo vào hồ sơ!',
      data: enrichRequestPayload(requestRow, requestRow.service),
    });
  } catch (error) {
    console.error('❌ [OneStopAdmin] POST /requests/:id/directive error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi lưu ý kiến chỉ đạo!',
    });
  }
});

/**
 * GET /api/admin/services/faculty-leaders
 * Lấy danh sách cấu hình Ban Chủ nhiệm Khoa (phục vụ cả ký duyệt Một cửa & Cảnh báo tốt nghiệp)
 */
adminRouter.get('/faculty-leaders', async (_req, res) => {
  try {
    const leaders = await FacultyLeader.findAll({
      order: [['facultyName', 'ASC'], ['roleTitle', 'ASC']],
    });
    let faculties = [];
    try {
      const pool = await getPool();
      const fRes = await pool.request().query('SELECT ID_khoa AS facultyId, Ten_khoa AS facultyName FROM dmKhoa WHERE ISNULL(isActive, 1) = 1 ORDER BY Ten_khoa');
      faculties = (fRes.recordset || []).map((f) => ({
        facultyId: Number(f.facultyId),
        facultyName: String(f.facultyName || '').trim(),
      }));
    } catch (_e) {}

    return res.json({ success: true, data: leaders, faculties });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Không thể tải danh sách Ban Chủ nhiệm Khoa!' });
  }
});

/**
 * POST /api/admin/services/faculty-leaders
 * Thêm hoặc cập nhật thành viên Ban Chủ nhiệm Khoa
 */
adminRouter.post('/faculty-leaders', async (req, res) => {
  try {
    const {
      facultyId = null,
      facultyName,
      leaderUsername,
      leaderFullName = '',
      leaderEmail = '',
      roleTitle = 'Trưởng khoa',
    } = req.body || {};

    if (!String(facultyName || '').trim() || !String(leaderUsername || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập đầy đủ Tên khoa và Mã tài khoản (username / Ma_cb) của Trưởng/Phó khoa!',
      });
    }

    const cleanUsername = String(leaderUsername).trim();
    const cleanFaculty = String(facultyName).trim();
    const matchedUser = await User.findOne({
      where: { username: { [Op.iLike]: cleanUsername } },
    });

    const [row] = await FacultyLeader.upsert({
      facultyId: facultyId ? parseInt(facultyId, 10) : null,
      facultyName: cleanFaculty,
      leaderUserId: matchedUser?.id || null,
      leaderUsername: cleanUsername,
      leaderFullName: String(leaderFullName || matchedUser?.fullName || cleanUsername).trim(),
      leaderEmail: String(leaderEmail || '').trim(),
      roleTitle: String(roleTitle || 'Trưởng khoa').trim(),
      isActive: true,
    });

    return res.json({
      success: true,
      message: `Đã lưu cấu hình ${roleTitle} cho ${cleanFaculty}!`,
      data: row,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || 'Lỗi lưu cấu hình BCN Khoa!' });
  }
});

/**
 * DELETE /api/admin/services/faculty-leaders/:id
 */
adminRouter.delete('/faculty-leaders/:id', async (req, res) => {
  try {
    const deleted = await FacultyLeader.destroy({ where: { id: req.params.id } });
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy bản ghi BCN Khoa!' });
    }
    return res.json({ success: true, message: 'Đã xóa phân quyền Ban Chủ nhiệm Khoa!' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa cấu hình BCN Khoa!' });
  }
});

/**
 * POST /api/admin/services/deferred-exams/scan
 * Kích hoạt quét thủ công sinh viên hoãn thi khớp đợt thi sắp tới -> Push đăng ký Thi ghép
 */
adminRouter.post('/deferred-exams/scan', async (_req, res) => {
  try {
    const result = await scanAndNotifyDeferredExams();
    return res.json({
      success: true,
      message: `Đã quét ${result.scannedStudents} SV: ${result.opportunitiesFound} cơ hội thi ghép chưa nộp đơn, xếp hàng ${result.pushesQueued} Push, gửi ${result.emailsSent || 0} Email.`,
      data: result,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi quét dữ liệu hoãn thi!' });
  }
});

/**
 * POST /api/admin/services/retake-classes/scan
 * Kích hoạt quét thủ công sinh viên nợ điểm F trùng môn sắp mở lớp ĐKHP -> Push thông báo SV
 */
adminRouter.post('/retake-classes/scan', async (_req, res) => {
  try {
    const { scanAndNotifyRetakeClasses } = require('../services/retakeClassAlertService');
    const result = await scanAndNotifyRetakeClasses();
    return res.json({
      success: true,
      message: `Đã quét ${result.scannedStudents} SV: ${result.matchedStudents} SV có môn điểm F chuẩn bị mở lớp, xếp hàng ${result.pushesQueued} Push.`,
      data: result,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi quét lớp mở môn điểm F!' });
  }
});

/**
 * POST /api/admin/services/send-digest
 * Kích hoạt gửi Email Báo cáo tổng hợp SLA Một cửa ngay lập tức
 */
adminRouter.post('/send-digest', async (_req, res) => {
  try {
    const result = await sendWeeklyOneStopDigestEmail();
    return res.json({
      success: true,
      message: result.sent
        ? 'Đã gửi Email báo cáo tổng hợp SLA Một cửa thành công!'
        : `Không gửi email (${result.reason || 'Chưa cấu hình SMTP hoặc không có người nhận'})`,
      data: result,
    });
  } catch (error) {
    console.error('❌ [OneStopAdmin] POST /send-digest error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi gửi báo cáo tổng hợp SLA!',
    });
  }
});

module.exports = {
  oneStopRouter: router,
  oneStopAdminRouter: adminRouter,
  parseAssigneeUsernames,
  isStaffAssignedToService,
};
