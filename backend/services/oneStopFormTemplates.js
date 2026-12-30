/**
 * Template Registry cho Đơn điện tử Một cửa Số (chuẩn thể thức Nghị định 30/2020/NĐ-CP).
 *
 * Kiến trúc:
 * - Khung văn bản hành chính dùng chung (Quốc hiệu, Tiêu ngữ, Kính gửi, Thông tin SV,
 *   Địa danh ngày tháng, Chữ ký số đa cấp, Phụ lục minh chứng, Chân trang QR) nằm tại oneStopPdfService.js.
 * - File này chỉ khai báo các yếu tố ĐẶC THÙ của từng mã thủ tục (title, recipients, intro,
 *   bảng chuyên biệt, danh sách trường ẩn tránh trùng lặp, lời cam kết, ô xác nhận phòng ban).
 * - Khi triển khai mẫu đơn mới trong tương lai: chỉ cần thêm 1 entry mới vào FORM_TEMPLATES
 *   (hoặc để dùng mẫu DEFAULT tự động cho các thủ tục hành chính đơn giản).
 */

const DEPARTMENT_LABELS = {
  DAO_TAO: 'Phòng Đào tạo',
  CTSV: 'Phòng Công tác Học sinh Sinh viên',
  CTHSSV: 'Phòng Công tác Học sinh Sinh viên',
  KH_TC: 'Phòng Kế hoạch - Tài chính',
  KHTC: 'Phòng Kế hoạch - Tài chính',
  KHAO_THI: 'Phòng Khảo thí & Đảm bảo chất lượng',
  QLCL: 'Phòng Quản lý Chất lượng',
  KTX: 'Ban Quản lý Ký túc xá',
  TT_CNTT: 'Trung tâm CNTT & Thư viện',
  CNTT: 'Trung tâm CNTT & Thư viện',
  SDH: 'Phòng Đào tạo Sau đại học',
  KHCN: 'Phòng Khoa học Công nghệ & Hợp tác quốc tế',
};

function resolveDepartmentDisplayName(rawDept) {
  const raw = String(rawDept || '').trim();
  if (!raw) return 'Phòng Đào tạo';
  const upper = raw.toUpperCase();
  return DEPARTMENT_LABELS[upper] || raw;
}

function buildStandardRecipients({ deptName, facultyName, className, approvalFlow = [] }) {
  const list = [`${deptName} – Trường Đại học Nông Lâm Thái Nguyên`];
  if (approvalFlow.includes('faculty')) {
    list.push(facultyName ? `Ban Chủ nhiệm ${facultyName}` : 'Ban Chủ nhiệm Khoa');
  }
  if (approvalFlow.includes('gvcn')) {
    list.push(className ? `Giáo viên chủ nhiệm lớp ${className}` : 'Giáo viên chủ nhiệm lớp');
  }
  return list;
}

const FORM_TEMPLATES = {
  DON_HOAN_THI: {
    title: 'ĐƠN XIN HOÃN THI KẾT THÚC HỌC PHẦN',
    recipients: ({ facultyName, className }) => [
      'Phòng Đào tạo – Trường Đại học Nông Lâm Thái Nguyên',
      facultyName ? `Ban Chủ nhiệm ${facultyName}` : 'Ban Chủ nhiệm Khoa',
      className ? `Giáo viên chủ nhiệm lớp ${className}` : 'Giáo viên chủ nhiệm lớp',
    ],
    introParagraph: () =>
      'Vì lý do chính đáng nêu dưới đây, em làm đơn này kính đề nghị Phòng Đào tạo, Ban Chủ nhiệm Khoa và Giáo viên chủ nhiệm xem xét, cho phép em được hoãn thi kết thúc học phần đối với các môn học sau và bảo lưu điểm đánh giá quá trình để đăng ký dự thi ghép ở đợt thi tiếp theo:',
    examTableMode: 'defer',
    hiddenFormKeys: [
      'courseName',
      'courseCode',
      'examBatchName',
      'examDate',
      'examPeriod',
      'examRoom',
      'sbd',
      'selectedExams',
      'studentProfile',
      'attachments',
    ],
    closingCommitment: () =>
      'Em xin cam đoan những thông tin và minh chứng gửi kèm là hoàn toàn đúng sự thật, đồng thời cam kết chủ động nộp đơn đăng ký thi ghép đúng thời hạn (trước thời điểm bắt đầu kỳ thi 02 tuần / 14 ngày) khi môn học được tổ chức thi trở lại. Em xin trân trọng cảm ơn!',
    showDepartmentApproval: true,
    departmentApprovalLabel: 'Phòng Đào tạo',
  },

  DANG_KY_THI_GHEP: {
    title: 'ĐƠN ĐĂNG KÝ THI GHÉP HỌC PHẦN',
    recipients: ({ facultyName, className }) => [
      'Phòng Đào tạo – Trường Đại học Nông Lâm Thái Nguyên',
      facultyName ? `Ban Chủ nhiệm ${facultyName}` : 'Ban Chủ nhiệm Khoa',
      className ? `Giáo viên chủ nhiệm lớp ${className}` : 'Giáo viên chủ nhiệm lớp',
    ],
    introParagraph: () =>
      'Em đã được Nhà trường đồng ý cho hoãn thi kết thúc học phần đối với các môn học dưới đây. Nay em làm đơn này kính đề nghị Phòng Đào tạo, Ban Chủ nhiệm Khoa và Giáo viên chủ nhiệm xem xét, cho phép em được đăng ký dự thi ghép cùng các đợt thi / lớp học phần đang tổ chức:',
    examTableMode: 'makeup',
    hiddenFormKeys: [
      'courseName',
      'courseCode',
      'examBatchName',
      'examDate',
      'examPeriod',
      'examRoom',
      'sbd',
      'selectedExams',
      'studentProfile',
      'attachments',
    ],
    closingCommitment: () =>
      'Em xin cam kết theo dõi đầy đủ lịch thi do Phòng Đào tạo thông báo và tham dự kỳ thi đúng thời gian, quy chế quy định. Em xin trân trọng cảm ơn!',
    showDepartmentApproval: true,
    departmentApprovalLabel: 'Phòng Đào tạo',
  },

  DON_BAO_LUU: {
    title: 'ĐƠN XIN BẢO LƯU KẾT QUẢ HỌC TẬP',
    recipients: ({ facultyName, className }) => [
      'Ban Giám hiệu Trường Đại học Nông Lâm Thái Nguyên',
      'Phòng Đào tạo – Trường Đại học Nông Lâm Thái Nguyên',
      facultyName ? `Ban Chủ nhiệm ${facultyName}` : 'Ban Chủ nhiệm Khoa',
      className ? `Giáo viên chủ nhiệm lớp ${className}` : 'Giáo viên chủ nhiệm lớp',
    ],
    introParagraph: () =>
      'Em làm đơn này kính đề nghị Nhà trường xem xét, cho phép em được tạm nghỉ học và bảo lưu kết quả học tập đã tích lũy với các thông tin cụ thể sau:',
    examTableMode: 'none',
    hiddenFormKeys: ['selectedExams', 'studentProfile', 'attachments'],
    closingCommitment: () =>
      'Em xin cam đoan thực hiện đúng quy chế đào tạo và làm thủ tục nhập học trở lại đúng thời hạn quy định. Em xin trân trọng cảm ơn!',
    showDepartmentApproval: true,
    departmentApprovalLabel: 'Phòng Đào tạo',
  },

  XN_SINH_VIEN: {
    title: 'GIẤY ĐỀ NGHỊ XÁC NHẬN SINH VIÊN',
    recipients: ({ deptName }) => [`${deptName} – Trường Đại học Nông Lâm Thái Nguyên`],
    introParagraph: () =>
      'Em làm đơn này kính đề nghị Nhà trường xác nhận hiện em đang là sinh viên học tập tại Trường Đại học Nông Lâm Thái Nguyên để phục vụ mục đích dưới đây:',
    examTableMode: 'none',
    hiddenFormKeys: ['selectedExams', 'studentProfile', 'attachments'],
    closingCommitment: () =>
      'Em xin cam đoan sử dụng giấy xác nhận đúng mục đích nêu trên và chịu trách nhiệm trước Nhà trường. Em xin trân trọng cảm ơn!',
    showDepartmentApproval: true,
  },

  GIAY_GIOI_THIEU: {
    title: 'ĐƠN ĐỀ NGHỊ CẤP GIẤY GIỚI THIỆU',
    recipients: ({ deptName, facultyName }) => [
      `${deptName} – Trường Đại học Nông Lâm Thái Nguyên`,
      ...(facultyName ? [`Ban Chủ nhiệm ${facultyName}`] : []),
    ],
    introParagraph: () =>
      'Em làm đơn này kính đề nghị Nhà trường cấp giấy giới thiệu để em đến liên hệ thực tập / thu thập số liệu tại đơn vị theo thông tin sau:',
    examTableMode: 'none',
    hiddenFormKeys: ['selectedExams', 'studentProfile', 'attachments'],
    closingCommitment: () =>
      'Em xin chấp hành nghiêm chỉnh nội quy của cơ quan, doanh nghiệp nơi đến liên hệ và quy định của Nhà trường. Em xin trân trọng cảm ơn!',
    showDepartmentApproval: true,
  },
};

function resolveFormTemplate({ request = {}, service = {} } = {}) {
  const code = String(request?.serviceCode || service?.code || '').trim().toUpperCase();
  const deptName = resolveDepartmentDisplayName(request?.assignedDepartment || service?.department);
  const formData = request?.formData && typeof request.formData === 'object' ? request.formData : {};
  const studentProfile =
    formData.studentProfile && typeof formData.studentProfile === 'object'
      ? formData.studentProfile
      : {};
  const facultyName = String(request?.studentFaculty || studentProfile.facultyName || '').trim();
  const className = String(request?.studentClass || studentProfile.className || '').trim();
  const approvalFlow = Array.isArray(request?.approvalFlow) ? request.approvalFlow : ['student'];

  const ctx = { request, service, code, deptName, facultyName, className, approvalFlow };
  const tpl = FORM_TEMPLATES[code];

  if (tpl) {
    return {
      code,
      deptName,
      title: tpl.title,
      recipients: tpl.recipients(ctx),
      introParagraph: tpl.introParagraph(ctx),
      examTableMode: tpl.examTableMode || 'none',
      hiddenFormKeys: new Set(tpl.hiddenFormKeys || []),
      closingCommitment: tpl.closingCommitment(ctx),
      showDepartmentApproval: tpl.showDepartmentApproval !== false,
      departmentApprovalLabel: tpl.departmentApprovalLabel || deptName,
    };
  }

  return {
    code,
    deptName,
    title: String(request?.serviceName || service?.name || 'ĐƠN ĐỀ NGHỊ GIẢI QUYẾT THỦ TỤC').toUpperCase(),
    recipients: buildStandardRecipients(ctx),
    introParagraph:
      'Em làm đơn này kính đề nghị Nhà trường và đơn vị chức năng xem xét, giải quyết đề nghị của em theo các nội dung dưới đây:',
    examTableMode: Array.isArray(formData.selectedExams) && formData.selectedExams.length > 0 ? 'defer' : 'none',
    hiddenFormKeys: new Set(['selectedExams', 'studentProfile', 'attachments']),
    closingCommitment:
      'Em xin cam đoan các thông tin kê khai là hoàn toàn chính xác và chịu trách nhiệm trước Nhà trường. Em xin trân trọng cảm ơn!',
    showDepartmentApproval: true,
    departmentApprovalLabel: deptName,
  };
}

module.exports = {
  DEPARTMENT_LABELS,
  FORM_TEMPLATES,
  resolveDepartmentDisplayName,
  resolveFormTemplate,
};
