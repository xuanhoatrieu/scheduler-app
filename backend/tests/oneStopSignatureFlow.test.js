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

test('oneStopPdfService + oneStopFormTemplates: chuẩn Nghị định 30 cho DON_HOAN_THI và DANG_KY_THI_GHEP (Kính gửi, ngày tháng, không lặp môn, phụ lục minh chứng, ô Phòng Đào tạo)', () => {
  const htmlDefer = renderSignedApplicationFormHtml({
    request: {
      requestCode: 'MC-2026-0991',
      serviceCode: 'DON_HOAN_THI',
      serviceName: 'Đơn xin hoãn thi kết thúc học phần',
      assignedDepartment: 'DAO_TAO',
      studentFullName: 'Trần Minh Khôi',
      studentUsername: 'DTN23531700009',
      studentClass: 'CNTT 55A',
      studentFaculty: 'Khoa Công nghệ thông tin',
      studentPhone: '0912345678',
      studentEmail: 'dtn23531700009@tuaf.edu.vn',
      approvalFlow: ['student', 'gvcn', 'faculty'],
      submittedAt: new Date('2026-12-30T02:00:00Z'),
      attachments: [
        { url: '/uploads/onegate/attachments/giay_vien.jpg', name: 'Giấy ra viện BV Đa khoa TW.jpg' },
        { url: 'https://evil.example.com/xss.png', name: 'Blocked external URL' }
      ],
      formData: {
        courseName: 'Tiếng Anh 1, Marketing',
        courseCode: 'NN703011',
        reason: 'Nằm viện điều trị nội trú',
        selectedExams: [
          { courseCode: 'NN703011', courseName: 'Tiếng Anh 1', examBatchName: 'ĐHCQ-Thi HK1 Đợt 2', examDate: '2026-12-31', examPeriod: 'Tiết 1-2', examRoom: 'P201', sbd: '015' }
        ]
      }
    },
    service: { code: 'DON_HOAN_THI', department: 'DAO_TAO' }
  });

  // 1. Kính gửi đúng 3 nơi + tên phòng tiếng Việt (không in mã DAO_TAO)
  assert.ok(htmlDefer.includes('Kính gửi:'));
  assert.ok(htmlDefer.includes('Phòng Đào tạo – Trường Đại học Nông Lâm Thái Nguyên'));
  assert.ok(htmlDefer.includes('Ban Chủ nhiệm Khoa Công nghệ thông tin'));
  assert.ok(htmlDefer.includes('Giáo viên chủ nhiệm lớp CNTT 55A'));
  assert.ok(!htmlDefer.includes('Đơn vị thụ lý: DAO_TAO'));
  // 2. Địa danh & ngày tháng làm đơn
  assert.ok(htmlDefer.includes('Thái Nguyên, ngày 30 tháng 12 năm 2026'));
  // 3. Không lặp trường courseName dạng bảng key-value khi đã có bảng selectedExams
  assert.ok(!htmlDefer.includes('Tiếng Anh 1, Marketing'));
  assert.ok(htmlDefer.includes('Nằm viện điều trị nội trú'));
  // 4. Lời văn chuẩn hoãn thi & cam kết đăng ký thi ghép đúng hạn (trước kỳ thi 02 tuần / 14 ngày)
  assert.ok(htmlDefer.includes('bảo lưu điểm đánh giá quá trình'));
  assert.ok(htmlDefer.includes('02 tuần / 14 ngày'));
  // 5. Phụ lục ảnh minh chứng an toàn (nhúng ảnh nội bộ, chặn URL ngoài)
  assert.ok(htmlDefer.includes('PHỤ LỤC: MINH CHỨNG ĐÍNH KÈM (1 tệp)'));
  assert.ok(htmlDefer.includes('/uploads/onegate/attachments/giay_vien.jpg'));
  assert.ok(!htmlDefer.includes('evil.example.com'));
  // 6. Không dùng viền nét đứt, có ô xác nhận Phòng Đào tạo
  assert.ok(!htmlDefer.includes('border: 1px dashed'));
  assert.ok(htmlDefer.includes('<div class="sig-role">Phòng Đào tạo</div>'));

  // Kiểm tra Đơn đăng ký thi ghép (DANG_KY_THI_GHEP) có bảng riêng cột "Đợt đã hoãn" & "Đợt thi / Lớp HP đăng ký thi ghép"
  const htmlMakeup = renderSignedApplicationFormHtml({
    request: {
      requestCode: 'MC-2026-0992',
      serviceCode: 'DANG_KY_THI_GHEP',
      assignedDepartment: 'DAO_TAO',
      studentFullName: 'Trần Minh Khôi',
      studentUsername: 'DTN23531700009',
      studentClass: 'CNTT 55A',
      studentFaculty: 'Khoa Công nghệ thông tin',
      approvalFlow: ['student', 'gvcn', 'faculty'],
      status: 'completed',
      assignedStaffName: 'Nguyễn Thị Lan (P. Đào tạo)',
      completedAt: new Date('2026-12-30T03:00:00Z'),
      formData: {
        selectedExams: [
          { courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', deferredTerm: 'HK2 2025-2026', examBatchName: 'Đợt 2 HK1 2026-2027', examClassName: 'VSVTY 01' }
        ]
      }
    },
    service: { code: 'DANG_KY_THI_GHEP', department: 'DAO_TAO' }
  });

  assert.ok(htmlMakeup.includes('ĐƠN ĐĂNG KÝ THI GHÉP HỌC PHẦN'));
  assert.ok(htmlMakeup.includes('Đợt đã hoãn'));
  assert.ok(htmlMakeup.includes('Đợt thi / Lớp HP đăng ký thi ghép'));
  assert.ok(htmlMakeup.includes('HK2 2025-2026'));
  assert.ok(htmlMakeup.includes('✓ Đã phê duyệt / Xác nhận'));
  assert.ok(htmlMakeup.includes('Nguyễn Thị Lan (P. Đào tạo)'));
});
