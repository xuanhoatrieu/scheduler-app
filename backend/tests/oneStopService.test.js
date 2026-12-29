process.env.DB_URI = process.env.DB_URI || 'postgres://localhost/test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-for-unit-tests';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  isWeekendVN,
  calculateBusinessDeadline,
  evaluateSlaStatus,
} = require('../utils/slaCalculator');

const {
  formatRequestCode,
  generateVerifyQrCode,
  generatePickupQrCode,
  buildVietQrPaymentInfo,
  detectFileExtensionFromBuffer,
  saveBase64Upload,
} = require('../utils/oneStopHelpers');

const {
  generateSimpleCertificatePdf,
  renderVerificationPageHtml,
} = require('../services/oneStopPdfService');

const { INITIAL_SERVICES } = require('../services/oneStopSeeder');
const {
  parseAssigneeUsernames,
  isStaffAssignedToService,
} = require('../routes/oneStopRoutes');
const scheduleRouter = require('../routes/schedule');

test('SLA Calculator: isWeekendVN nhận diện đúng Thứ 7, Chủ Nhật và Ngày thường theo giờ VN', () => {
  // 2026-10-16 là Thứ Sáu
  const friday = new Date('2026-10-16T09:00:00+07:00');
  // 2026-10-17 là Thứ Bảy
  const saturday = new Date('2026-10-17T09:00:00+07:00');
  // 2026-10-18 là Chủ Nhật
  const sunday = new Date('2026-10-18T09:00:00+07:00');

  assert.equal(isWeekendVN(friday), false);
  assert.equal(isWeekendVN(saturday), true);
  assert.equal(isWeekendVN(sunday), true);
});

test('SLA Calculator: calculateBusinessDeadline tự động bỏ qua Thứ Bảy và Chủ Nhật', () => {
  // Nộp lúc 10:00 sáng Thứ Sáu (2026-10-16) với SLA 24h -> Phải rơi vào 10:00 sáng Thứ Hai (2026-10-19)
  const fridayMorning = new Date('2026-10-16T10:00:00+07:00');
  const deadline = calculateBusinessDeadline(fridayMorning, 24);
  const expectedMonday = new Date('2026-10-19T10:00:00+07:00');

  assert.equal(deadline.getTime(), expectedMonday.getTime());
});

test('SLA Calculator: evaluateSlaStatus nhận diện đúng trạng thái Sắp hết hạn (<=4h) và Quá hạn', () => {
  const now = new Date('2026-10-16T10:00:00+07:00');
  const nearDueDeadline = new Date('2026-10-16T12:30:00+07:00'); // Còn 2.5h
  const overdueDeadline = new Date('2026-10-16T08:00:00+07:00'); // Đã trễ 2h

  const nearStatus = evaluateSlaStatus(
    { status: 'processing', deadlineAt: nearDueDeadline },
    now
  );
  assert.equal(nearStatus.isNearDue, true);
  assert.equal(nearStatus.isOverdue, false);

  const overdueStatus = evaluateSlaStatus(
    { status: 'processing', deadlineAt: overdueDeadline },
    now
  );
  assert.equal(overdueStatus.isOverdue, true);
  assert.equal(overdueStatus.overdueHours, 2);

  // Khi đang chờ sinh viên nộp lệ phí (pending_payment), không tính là lỗi quá hạn của cán bộ
  const pausedStatus = evaluateSlaStatus(
    { status: 'pending_payment', deadlineAt: overdueDeadline },
    now
  );
  assert.equal(pausedStatus.isOverdue, false);
});

test('OneStop Helpers: formatRequestCode, QR codes và VietQR URL đúng chuẩn', () => {
  assert.equal(formatRequestCode(2026, 42), 'MC-2026-0042');

  const verifyCode = generateVerifyQrCode();
  assert.match(verifyCode, /^TUAF-[A-F0-9]{20}$/);

  const pickupCode = generatePickupQrCode('MC-2026-0042');
  assert.match(pickupCode, /^PICKUP-MC-2026-0042-[A-F0-9]{6}$/);

  const vietQr = buildVietQrPaymentInfo({
    requestCode: 'MC-2026-0042',
    studentUsername: 'DTN215',
    feeAmount: 20000,
  });
  assert.equal(vietQr.amount, 20000);
  assert.equal(vietQr.transferSyntax, 'MC20260042 DTN215');
  assert.ok(vietQr.qrImageUrl.includes('https://img.vietqr.io/image/'));
});

test('OneStop Helpers: saveBase64Upload chấp nhận PNG hợp lệ và từ chối định dạng nguy hiểm', () => {
  const validPngB64 =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const saved = saveBase64Upload({
    base64Data: validPngB64,
    subFolder: 'receipts',
  });
  assert.ok(saved.fileUrl.startsWith('/uploads/onegate/receipts/'));
  assert.equal(saved.extension, '.png');

  // Dọn dẹp file test
  const diskPath = path.resolve(__dirname, '..', 'public', saved.fileUrl.replace(/^\/+/, ''));
  if (fs.existsSync(diskPath)) fs.unlinkSync(diskPath);

  // Từ chối thư mục không thuộc whitelist
  assert.throws(() => {
    saveBase64Upload({ base64Data: validPngB64, subFolder: '../etc' });
  }, /Thư mục lưu trữ không hợp lệ/);

  // Từ chối nội dung giả mạo không phải ảnh/PDF
  const fakeScriptB64 = Buffer.from('<script>alert(1)</script>', 'utf8').toString('base64');
  assert.throws(() => {
    saveBase64Upload({ base64Data: fakeScriptB64, subFolder: 'attachments' });
  }, /Định dạng tệp không được phép/);
});

test('OneStop PDF & Verification: Tạo PDF hợp lệ và chống XSS trên trang xác thực công khai', () => {
  const cert = generateSimpleCertificatePdf({
    requestCode: 'MC-2026-0099',
    verifyQrCode: 'TUAF-TESTVERIFY123456',
    serviceName: 'Cấp Giấy xác nhận sinh viên',
    studentFullName: 'Nguyễn Văn Sinh Viên',
    studentUsername: 'DTN001',
    studentClass: 'K55-CNTT',
    department: 'Phòng Công tác HSSV',
  });

  assert.ok(cert.fileUrl.endsWith('.pdf'));
  const diskPath = path.resolve(__dirname, '..', 'public', cert.fileUrl.replace(/^\/+/, ''));
  assert.ok(fs.existsSync(diskPath));
  const content = fs.readFileSync(diskPath, 'utf8');
  assert.ok(content.startsWith('%PDF-1.4'));
  fs.unlinkSync(diskPath);

  // Kiểm tra chống XSS trong renderVerificationPageHtml
  const html = renderVerificationPageHtml({
    request: {
      requestCode: 'MC-2026-0099',
      verifyQrCode: 'TUAF-TESTVERIFY123456',
      serviceName: 'Cấp Giấy <script>alert("xss")</script>',
      studentFullName: '<img src=x onerror=alert(1)>',
      assignedDepartment: 'Phòng Công tác HSSV',
    },
  });
  assert.ok(!html.includes('<script>alert("xss")</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
});

test('OneStop Seeder: Chứa đủ 10 thủ tục (không có BANG_DIEM_QR; Xin hoãn thi & Đăng ký thi ghép thuộc Phòng Đào tạo 3 cấp duyệt)', () => {
  assert.equal(INITIAL_SERVICES.length, 10);
  assert.equal(INITIAL_SERVICES.find((s) => s.code === 'BANG_DIEM_QR'), undefined);
  const activePhase1 = INITIAL_SERVICES.filter((s) => s.isActive);
  const inactivePhase2 = INITIAL_SERVICES.filter((s) => !s.isActive);
  assert.equal(activePhase1.length, 6);
  assert.equal(inactivePhase2.length, 4);

  const deferSrv = INITIAL_SERVICES.find((s) => s.code === 'DON_HOAN_THI');
  const makeupSrv = INITIAL_SERVICES.find((s) => s.code === 'DANG_KY_THI_GHEP');
  assert.ok(deferSrv && deferSrv.isActive);
  assert.ok(makeupSrv && makeupSrv.isActive);
  assert.equal(deferSrv.department, 'DAO_TAO');
  assert.equal(makeupSrv.department, 'DAO_TAO');
  assert.deepEqual(deferSrv.approvalFlow, ['student', 'gvcn', 'faculty']);
  assert.deepEqual(makeupSrv.approvalFlow, ['student', 'gvcn', 'faculty']);
});

test('OneStop RBAC: Phân quyền chính xác Giảng viên thường vs Chuyên viên phòng ban phụ trách thủ tục', () => {
  assert.deepEqual(parseAssigneeUsernames(' NTL158 , dtn002; cthssv@tuaf.edu.vn '), [
    'ntl158',
    'dtn002',
    'cthssv@tuaf.edu.vn',
  ]);

  const serviceCthssv = {
    id: 1,
    code: 'GXN_SV',
    assigneeUserId: 12,
    assigneeUsername: 'NTL158, cthssv@tuaf.edu.vn',
  };

  // 1. Giảng viên thông thường không nằm trong danh sách phụ trách -> bị từ chối (false)
  const regularLecturer = {
    id: 99,
    username: 'GV_THUONG_01',
    email: 'gv01@tuaf.edu.vn',
    role: 'lecturer',
  };
  assert.equal(isStaffAssignedToService(regularLecturer, serviceCthssv), false);

  // 2. Chuyên viên phòng ban được gán theo username (không phân biệt hoa thường) -> được phép (true)
  const assignedStaffByUsername = {
    id: 50,
    username: 'ntl158',
    email: 'other@tuaf.edu.vn',
    role: 'lecturer',
  };
  assert.equal(isStaffAssignedToService(assignedStaffByUsername, serviceCthssv), true);

  // 3. Chuyên viên phòng ban được gán theo email hoặc assigneeUserId -> được phép (true)
  const assignedStaffByEmail = {
    id: 77,
    username: 'CB_CTHSSV',
    email: 'CTHSSV@tuaf.edu.vn',
    role: 'lecturer',
  };
  assert.equal(isStaffAssignedToService(assignedStaffByEmail, serviceCthssv), true);

  const assignedStaffById = {
    id: 12,
    username: 'ANOTHER_USER',
    role: 'staff',
  };
  assert.equal(isStaffAssignedToService(assignedStaffById, serviceCthssv), true);
});

test('OneStop Seeder: Mọi thủ tục đều có cấu hình pickupLocation và bỏ trường graduationYear trên App SV', () => {
  for (const srv of INITIAL_SERVICES) {
    assert.ok(
      srv.pickupLocation && String(srv.pickupLocation).trim().length > 0,
      `Thủ tục ${srv.code} phải có pickupLocation mặc định`
    );
    const hasGradYear = (srv.formSchema || []).some(
      (f) => (f.name || f.key) === 'graduationYear'
    );
    assert.equal(
      hasGradYear,
      false,
      `Thủ tục ${srv.code} không được bắt sinh viên đang học nhập graduationYear`
    );
  }
});

test('Graduation Standards: Chuẩn Ngoại ngữ yêu cầu đủ 3 học phần Tiếng Anh đạt C trở lên & Chuẩn Tin học (THĐC / CNS&AI >= C)', () => {
  const evaluateGraduationStandards = scheduleRouter.evaluateGraduationStandards;

  // 1. Mới chỉ đạt 1 môn Tiếng Anh 2 (Điểm C) + Nhập môn CNS & AI (Điểm B) + môn chuyên ngành AI
  const partialRes = evaluateGraduationStandards([
    { courseCode: 'NN703012', courseName: 'Tiếng Anh 2', letterGrade: 'C', totalGrade4: 2.0 },
    {
      courseCode: 'NN703008',
      courseName: 'Nhập môn Công nghệ số và Trí tuệ nhân tạo',
      letterGrade: 'B',
      totalGrade4: 3.0,
    },
  ]);
  assert.equal(partialRes.foreignLanguage.isPassed, false);
  assert.equal(partialRes.foreignLanguage.passedCount, 1);
  assert.equal(partialRes.foreignLanguage.requiredCount, 3);
  assert.equal(partialRes.foreignLanguage.courses.length, 3);
  assert.equal(partialRes.informationTechnology.isPassed, true);
  assert.equal(partialRes.informationTechnology.letterGrade, 'B');

  // 2. Học 3 môn Tiếng Anh nhưng Tiếng Anh 3 chỉ đạt D (1.0 < 2.0) -> Chưa đạt chuẩn Ngoại ngữ
  const twoPassedOneD = evaluateGraduationStandards([
    { courseCode: 'NN703011', courseName: 'Tiếng Anh 1', letterGrade: 'B', totalGrade4: 3.0 },
    { courseCode: 'NN703012', courseName: 'Tiếng Anh 2', letterGrade: 'C', totalGrade4: 2.0 },
    { courseCode: 'NN702013', courseName: 'Tiếng Anh 3', letterGrade: 'D', totalGrade4: 1.0 },
    { courseCode: 'QT703051', courseName: 'Nền tảng của Trí tuệ nhân tạo', letterGrade: 'A', totalGrade4: 4.0 },
  ]);
  assert.equal(twoPassedOneD.foreignLanguage.isPassed, false);
  assert.equal(twoPassedOneD.foreignLanguage.passedCount, 2);
  // Môn chuyên ngành QT703051 không được tính nhầm là Chuẩn đầu ra Tin học
  assert.equal(twoPassedOneD.informationTechnology.isPassed, false);

  // 3. Đạt đủ cả 3 học phần Tiếng Anh 1, 2, 3 từ C trở lên + Tin học đại cương đạt C -> Đạt cả 2 chuẩn
  const fullPass = evaluateGraduationStandards([
    { courseCode: 'NN703011', courseName: 'Tiếng Anh 1', letterGrade: 'C+', totalGrade4: 2.5 },
    { courseCode: 'NN703012', courseName: 'Tiếng Anh 2', letterGrade: 'C', totalGrade4: 2.0 },
    { courseCode: 'NN702013', courseName: 'Tiếng Anh 3', letterGrade: 'B', totalGrade4: 3.0 },
    { courseCode: 'NN702008', courseName: 'Tin học đại cương', letterGrade: 'C', totalGrade4: 2.0 },
  ]);
  assert.equal(fullPass.foreignLanguage.isPassed, true);
  assert.equal(fullPass.foreignLanguage.passedCount, 3);
  assert.equal(fullPass.informationTechnology.isPassed, true);
  assert.equal(fullPass.informationTechnology.courseName, 'Tin học đại cương');
});
