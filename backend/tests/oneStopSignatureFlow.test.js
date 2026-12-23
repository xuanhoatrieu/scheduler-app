process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  normalizeApprovalFlow,
  computeInitialStatusAfterStudentSubmit,
  computeNextStatusAfterGvcnSign,
  computeNextStatusAfterFacultySign,
  computeSignatureHash,
  isFacultyLeaderAuthorizedForFaculty
} = require('../utils/oneStopApprovalFlow');
const {
  renderSignedApplicationFormHtml,
  saveSignedApplicationForm
} = require('../services/oneStopPdfService');

test('oneStopApprovalFlow: chuẩn hóa chuỗi cấp ký duyệt và luồng 1 cấp (chỉ cần chữ ký SV)', () => {
  assert.deepEqual(normalizeApprovalFlow([]), ['student']);
  assert.deepEqual(normalizeApprovalFlow(['faculty', 'gvcn']), ['student', 'gvcn', 'faculty']);

  // Đơn chỉ cần chữ ký SV (không lệ phí) -> chuyển thẳng 'submitted' tới Cán bộ phòng
  assert.equal(
    computeInitialStatusAfterStudentSubmit({ approvalFlow: ['student'], totalFee: 0 }),
    'submitted'
  );
  // Đơn chỉ cần chữ ký SV (có lệ phí) -> 'pending_payment'
  assert.equal(
    computeInitialStatusAfterStudentSubmit({ approvalFlow: ['student'], totalFee: 40000 }),
    'pending_payment'
  );
});

test('oneStopApprovalFlow: luồng 3 cấp (SV xin chữ ký -> GVCN ký -> BCN Khoa ký -> Cán bộ phòng)', () => {
  const flow = ['student', 'gvcn', 'faculty'];
  // Bước 1: SV nhấn xin chữ ký -> chờ GVCN ký
  assert.equal(
    computeInitialStatusAfterStudentSubmit({ approvalFlow: flow, totalFee: 0 }),
    'pending_gvcn'
  );
  // Bước 2: GVCN ký đồng ý -> chuyển BCN Khoa ký
  assert.equal(
    computeNextStatusAfterGvcnSign({ approvalFlow: flow, totalFee: 0, approved: true }),
    'pending_faculty'
  );
  // Bước 2 (Negative): GVCN từ chối -> rejected
  assert.equal(
    computeNextStatusAfterGvcnSign({ approvalFlow: flow, totalFee: 0, approved: false }),
    'rejected'
  );
  // Bước 3: BCN Khoa ký đồng ý -> chuyển Cán bộ phòng xử lý ('submitted')
  assert.equal(
    computeNextStatusAfterFacultySign({ totalFee: 0, approved: true }),
    'submitted'
  );
  // Bước 3 (Negative): BCN Khoa từ chối -> rejected
  assert.equal(
    computeNextStatusAfterFacultySign({ totalFee: 0, approved: false }),
    'rejected'
  );
});

test('oneStopApprovalFlow: kiểm tra thẩm quyền Ban Chủ nhiệm Khoa (chặn ký hộ Khoa khác) & hash định danh', () => {
  const leaders = [
    { facultyName: 'Khoa Chăn nuôi Thú y', isActive: true },
    { facultyName: 'Khoa Nông học', isActive: false }
  ];
  assert.equal(isFacultyLeaderAuthorizedForFaculty(leaders, 'Khoa Chăn nuôi Thú y'), true);
  assert.equal(isFacultyLeaderAuthorizedForFaculty(leaders, 'Khoa Kinh tế và PTNT'), false);
  assert.equal(isFacultyLeaderAuthorizedForFaculty(leaders, 'Khoa Nông học'), false);

  const h1 = computeSignatureHash({ userId: 'u1', username: 'DTC001', base64Data: 'abc' });
  const h2 = computeSignatureHash({ userId: 'u2', username: 'DTC002', base64Data: 'abc' });
  assert.equal(h1.length, 64);
  assert.notEqual(h1, h2, 'Cùng ảnh nhưng khác tài khoản phải cho hash định danh khác nhau');
});

test('oneStopPdfService: sinh bản Đơn điện tử tiếng Việt có dấu nhúng chữ ký 3 cấp & chống XSS', () => {
  const validPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const html = renderSignedApplicationFormHtml({
    request: {
      requestCode: 'MC-2026-0888',
      serviceName: 'Đơn xin bảo lưu kết quả học tập',
      assignedDepartment: 'DAO_TAO',
      studentFullName: 'Nguyễn Văn <script>alert(1)</script>',
      studentUsername: 'DTC245200001',
      studentClass: 'TY 56N01',
      studentFaculty: 'Khoa Chăn nuôi Thú y',
      approvalFlow: ['student', 'gvcn', 'faculty'],
      formData: { reason: 'Đi nghĩa vụ quân sự' },
      studentSignedAt: new Date(),
      gvcnSignedBy: 'TS. GVCN A',
      gvcnSignedAt: new Date(),
      facultySignedBy: 'PGS.TS Trưởng Khoa B',
      facultySignedAt: new Date(),
      verifyQrCode: 'TUAF-VERIFY8888'
    },
    signatures: { student: validPng, gvcn: validPng, faculty: validPng }
  });

  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('Ban Chủ nhiệm Khoa'));
  assert.ok(html.includes('Giáo viên Chủ nhiệm'));
  assert.ok(html.includes('PGS.TS Trưởng Khoa B'));
  assert.ok(html.includes('Đi nghĩa vụ quân sự'));

  const saved = saveSignedApplicationForm({
    request: { requestCode: 'MC-2026-0888', studentFullName: 'SV Test', approvalFlow: ['student'] },
    signatures: { student: validPng }
  });
  assert.ok(saved.fileUrl.startsWith('/uploads/onegate/forms/'));
  const diskPath = path.resolve(__dirname, '..', 'public', saved.fileUrl.replace(/^\/+/, ''));
  assert.ok(fs.existsSync(diskPath));
  fs.unlinkSync(diskPath);
});
