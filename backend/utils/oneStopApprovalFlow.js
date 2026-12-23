/**
 * Quy tắc luồng ký duyệt điện tử Một cửa (SV -> GVCN -> Ban Chủ nhiệm Khoa -> Cán bộ phòng).
 * Hàm thuần (không chạm DB/mạng) để kiểm thử đơn vị Positive & Negative chặt chẽ.
 */
const crypto = require('crypto');

const VALID_APPROVAL_STAGES = ['student', 'gvcn', 'faculty'];

/**
 * Chuẩn hóa mảng approvalFlow về danh sách các cấp hợp lệ theo thứ tự cố định: student -> gvcn -> faculty
 */
function normalizeApprovalFlow(flow) {
  const arr = Array.isArray(flow) ? flow : ['student'];
  const cleaned = new Set(['student']); // Sinh viên luôn là người ký đơn đầu tiên
  for (const s of arr) {
    const k = String(s || '').trim().toLowerCase();
    if (VALID_APPROVAL_STAGES.includes(k)) cleaned.add(k);
  }
  return VALID_APPROVAL_STAGES.filter((stage) => cleaned.has(stage));
}

/**
 * Xác định trạng thái ban đầu ngay sau khi Sinh viên ký & gửi đơn Một cửa:
 * - Nếu thủ tục cần GVCN ký -> 'pending_gvcn' (chuyển GVCN ký trước)
 * - Nếu chỉ cần BCN Khoa ký (không qua GVCN) -> 'pending_faculty'
 * - Nếu chỉ cần chữ ký SV (không cần GVCN/Khoa) -> chuyển thẳng 'submitted' (hoặc 'pending_payment' nếu có lệ phí)
 */
function computeInitialStatusAfterStudentSubmit({ approvalFlow = ['student'], totalFee = 0 } = {}) {
  const flow = normalizeApprovalFlow(approvalFlow);
  if (flow.includes('gvcn')) return 'pending_gvcn';
  if (flow.includes('faculty')) return 'pending_faculty';
  return Number(totalFee) > 0 ? 'pending_payment' : 'submitted';
}

/**
 * Xác định trạng thái kế tiếp sau khi GVCN thực hiện ký duyệt hoặc từ chối
 */
function computeNextStatusAfterGvcnSign({ approvalFlow = ['student', 'gvcn'], totalFee = 0, approved = true } = {}) {
  if (!approved) return 'rejected';
  const flow = normalizeApprovalFlow(approvalFlow);
  if (flow.includes('faculty')) return 'pending_faculty';
  return Number(totalFee) > 0 ? 'pending_payment' : 'submitted';
}

/**
 * Xác định trạng thái kế tiếp sau khi Ban Chủ nhiệm Khoa thực hiện ký duyệt hoặc từ chối
 */
function computeNextStatusAfterFacultySign({ totalFee = 0, approved = true } = {}) {
  if (!approved) return 'rejected';
  return Number(totalFee) > 0 ? 'pending_payment' : 'submitted';
}

/**
 * Sinh mã băm SHA-256 gắn định danh tài khoản + dữ liệu chữ ký
 */
function computeSignatureHash({ userId, username, base64Data }) {
  return crypto
    .createHash('sha256')
    .update(`${String(userId || '')}|${String(username || '').toLowerCase()}|${String(base64Data || '')}`)
    .digest('hex');
}

/**
 * Kiểm tra cán bộ BCN Khoa có quyền ký duyệt hồ sơ của khoa `studentFaculty` không
 */
function isFacultyLeaderAuthorizedForFaculty(leaderRecords = [], studentFaculty = '') {
  if (!Array.isArray(leaderRecords) || leaderRecords.length === 0) return false;
  const target = String(studentFaculty || '').trim().toLowerCase();
  if (!target) return true; // Nếu hồ sơ chưa ghi tên khoa cụ thể thì cho phép BCN Khoa hợp lệ xem/xử lý
  return leaderRecords.some((rec) => {
    if (rec.isActive === false) return false;
    const fName = String(rec.facultyName || '').trim().toLowerCase();
    return fName && (fName === target || fName.includes(target) || target.includes(fName));
  });
}

module.exports = {
  VALID_APPROVAL_STAGES,
  normalizeApprovalFlow,
  computeInitialStatusAfterStudentSubmit,
  computeNextStatusAfterGvcnSign,
  computeNextStatusAfterFacultySign,
  computeSignatureHash,
  isFacultyLeaderAuthorizedForFaculty
};
