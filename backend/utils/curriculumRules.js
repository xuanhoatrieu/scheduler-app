/**
 * Bộ quy tắc chuẩn hóa Khung Chương trình Đào tạo (CTĐT) & Tính tổng tín chỉ TUAF.
 * Hàm thuần (không đụng DB/mạng) — dùng chung cho API /api/curriculum (Phase 2)
 * và dịch vụ Cảnh báo sớm SV sắp ra trường (Phase 5).
 *
 * Quy tắc nghiệp vụ đã chốt:
 * 1. Lấy đúng theo Hệ đào tạo, Ngành đào tạo, Khóa và Lớp (ID_dt của SV/Lớp).
 * 2. Hiển thị tổng môn và các môn phân bổ từ Học kỳ 1 đến học kỳ có môn tốt nghiệp (8, 9, 10+ kỳ).
 * 3. Nguyên tắc tính tổng tín chỉ:
 *    - Ngành Cử nhân (bachelor): KHÔNG tính GDTC, GDQP và các môn Rèn nghề.
 *    - Ngành Kỹ sư (engineer) & Thú y (vet): CHỈ không tính GDTC và GDQP (CÓ tính các môn Rèn nghề).
 */

const PE_KEYWORDS = [
  'giáo dục thể chất',
  'giao duc the chat',
  'thể chất',
  'bóng chuyền',
  'cầu lông',
  'bóng đá',
  'pickleball',
  'bóng rổ',
  'bóng ném',
  'điền kinh',
  'bơi lội',
  'võ',
  'golf',
  'aerobic',
  'cờ vua',
  'bóng bàn'
];

const GDQP_KEYWORDS = [
  'giáo dục quốc phòng',
  'giao duc quoc phong',
  'quốc phòng',
  'quoc phong',
  'an ninh quốc phòng'
];

const REN_NGHE_KEYWORDS = [
  'rèn nghề',
  'ren nghe',
  'thực tập rèn nghề',
  'thuc tap ren nghe'
];

const GRADUATION_KEYWORDS = [
  'thực tập tốt nghiệp',
  'thuc tap tot nghiep',
  'khóa luận tốt nghiệp',
  'khoa luan tot nghiep',
  'đồ án tốt nghiệp',
  'do an tot nghiep',
  'luận văn tốt nghiệp',
  'luan van tot nghiep',
  'thi tốt nghiệp'
];

// Nhóm mã ngành Cử nhân điển hình tại TUAF (Kinh tế, Quản lý, Kế toán, Du lịch, Môi trường, Thông tin, CNSH bậc Cử nhân...)
const EXPLICIT_BACHELOR_MAJOR_CODES = new Set([
  '7620115', // Kinh tế nông nghiệp
  '7340120', // Kinh doanh quốc tế
  '7340301', // Tài chính - Kế toán / Kế toán
  '7340101', // Quản trị kinh doanh
  '7320205', // Quản lý thông tin
  '7420201', // Công nghệ sinh học (Cử nhân 4 năm)
  '7440301', // Khoa học môi trường (Cử nhân)
  '7850101', // Quản lý tài nguyên và môi trường
  '7810101', // Du lịch / Du lịch sinh thái
  '7340116', // Bất động sản
  '7580105', // Quy hoạch / Quản lý phát triển đô thị & BĐS
  '7220201', // Ngôn ngữ Anh
  '7620116'  // Phát triển nông thôn
]);

// Nhóm mã ngành Kỹ sư điển hình tại TUAF
const EXPLICIT_ENGINEER_MAJOR_CODES = new Set([
  '7480201', // Công nghệ và đổi mới sáng tạo / CNTT
  '7540101', // Công nghệ thực phẩm
  '7540106', // Đảm bảo chất lượng và an toàn thực phẩm
  '7540104', // Công nghệ sau thu hoạch
  '7549002', // Dược liệu và hợp chất thiên nhiên
  '7620101', // Nông nghiệp / NNCNC
  '7620105', // Chăn nuôi / CNTY
  '76201052', // Chăn nuôi thú y
  '7620110', // Khoa học cây trồng
  '7620112', // Bảo vệ thực vật
  '7620205', // Lâm sinh
  '7620201', // Lâm học
  '7620211', // Quản lý tài nguyên rừng
  '7510406', // Công nghệ kỹ thuật môi trường
  '7520103', // Kỹ thuật cơ khí / cơ điện tử
  '7510201'  // Công nghệ kỹ thuật cơ khí
]);

function normalizeText(val) {
  return String(val || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Nhận diện môn Giáo dục thể chất (GDTC)
 */
function isGdtcCourse(course = {}) {
  const code = String(course.courseCode || '').toUpperCase().trim();
  const name = normalizeText(course.courseName);
  const blockName = normalizeText(course.knowledgeBlock || course.blockName);
  const kienThucId = Number(course.kienThucId ?? course.knowledgeBlockId ?? 0);

  if (kienThucId === 8) return true;
  if (blockName.includes('thể chất') || blockName.includes('the chat')) return true;
  if (code.startsWith('CB701') || code.startsWith('GDTC') || /^TC\d/.test(code)) return true;
  return PE_KEYWORDS.some((kw) => name.includes(kw));
}

/**
 * Nhận diện môn Giáo dục quốc phòng - An ninh (GDQP)
 */
function isGdqpCourse(course = {}) {
  const code = String(course.courseCode || '').toUpperCase().trim();
  const name = normalizeText(course.courseName);
  const blockName = normalizeText(course.knowledgeBlock || course.blockName);
  const kienThucId = Number(course.kienThucId ?? course.knowledgeBlockId ?? 0);

  if (kienThucId === 9) return true;
  if (blockName.includes('quốc phòng') || blockName.includes('quoc phong')) return true;
  if (code.includes('GDQP') || code.startsWith('QP') || code.startsWith('QS')) return true;
  return GDQP_KEYWORDS.some((kw) => name.includes(kw));
}

/**
 * Nhận diện môn Rèn nghề
 */
function isRenNgheCourse(course = {}) {
  const code = String(course.courseCode || '').toUpperCase().trim();
  const name = normalizeText(course.courseName);
  const blockName = normalizeText(course.knowledgeBlock || course.blockName);
  const kienThucId = Number(course.kienThucId ?? course.knowledgeBlockId ?? 0);

  if (kienThucId === 15) return true;
  if (blockName.includes('rèn nghề') || blockName.includes('ren nghe')) return true;
  if (REN_NGHE_KEYWORDS.some((kw) => name.includes(kw))) return true;
  if (/^RN\d/.test(code)) return true;
  return false;
}

/**
 * Nhận diện môn Tốt nghiệp / Khóa luận tốt nghiệp
 */
function isGraduationCourse(course = {}) {
  if (course.isGraduationCourse || course.Mon_tot_nghiep || course.Mon_khoa_luan) return true;
  const kienThucId = Number(course.kienThucId ?? course.knowledgeBlockId ?? 0);
  if (kienThucId === 6) return true;
  const name = normalizeText(course.courseName);
  return GRADUATION_KEYWORDS.some((kw) => name.includes(kw));
}

/**
 * Xác định bậc đào tạo (degreeType) cho chương trình đào tạo:
 * - 'vet'      : Bác sĩ Thú y (chỉ loại GDTC + GDQP; CÓ tính Rèn nghề)
 * - 'engineer' : Kỹ sư (chỉ loại GDTC + GDQP; CÓ tính Rèn nghề)
 * - 'bachelor' : Cử nhân (loại GDTC + GDQP + Rèn nghề)
 *
 * @param {Object} meta - Thông tin ngành/lớp/CTĐT
 * @param {Array} [courses=[]] - Danh sách môn trong khung CTĐT (tùy chọn để hỗ trợ nhận diện quy mô tín chỉ)
 * @returns {{ degreeType: 'bachelor'|'engineer'|'vet', degreeLabel: string, excludeRenNghe: boolean, creditRuleNote: string }}
 */
function classifyDegreeProgram(meta = {}, courses = []) {
  const majorCode = String(meta.majorCode || meta.Ma_nganh || '').trim();
  const majorName = normalizeText(meta.majorName || meta.Ten_nganh || meta.specialtyName || meta.Chuyen_nganh);
  const className = normalizeText(meta.className || meta.Ten_lop);
  const durationYears = Number(meta.durationYears ?? meta.ThoiGianDaoTao ?? meta.So_nam_dao_tao ?? 0);
  const isTechnicalFlag = Boolean(meta.isTechnical ?? meta.Ky_thuat);

  // 1. Thú y (Bác sĩ Thú y — 5 năm / 9-10 kỳ)
  if (
    majorCode.startsWith('764') ||
    majorName.includes('thú y') ||
    majorName.includes('thu y') ||
    /\b(ty|dty)\b/.test(className)
  ) {
    return {
      degreeType: 'vet',
      degreeLabel: 'Bác sĩ Thú y',
      excludeRenNghe: false,
      creditRuleNote: 'Không tính GDTC & GDQP (có tính các môn Rèn nghề)'
    };
  }

  // 2. Nếu tên ngành/chuyên ngành ghi rõ Kỹ sư hoặc Cử nhân
  if (majorName.includes('kỹ sư') || majorName.includes('ky su')) {
    return {
      degreeType: 'engineer',
      degreeLabel: 'Kỹ sư',
      excludeRenNghe: false,
      creditRuleNote: 'Không tính GDTC & GDQP (có tính các môn Rèn nghề)'
    };
  }
  if (majorName.includes('cử nhân') || majorName.includes('cu nhan')) {
    return {
      degreeType: 'bachelor',
      degreeLabel: 'Cử nhân',
      excludeRenNghe: true,
      creditRuleNote: 'Không tính GDTC, GDQP và các môn Rèn nghề'
    };
  }

  // 3. Đối chiếu bảng mã ngành Cử nhân / Kỹ sư chính thức tại TUAF
  if (majorCode && EXPLICIT_BACHELOR_MAJOR_CODES.has(majorCode)) {
    return {
      degreeType: 'bachelor',
      degreeLabel: 'Cử nhân',
      excludeRenNghe: true,
      creditRuleNote: 'Không tính GDTC, GDQP và các môn Rèn nghề'
    };
  }

  if (
    isTechnicalFlag ||
    durationYears >= 4.5 ||
    (majorCode && EXPLICIT_ENGINEER_MAJOR_CODES.has(majorCode))
  ) {
    return {
      degreeType: 'engineer',
      degreeLabel: 'Kỹ sư',
      excludeRenNghe: false,
      creditRuleNote: 'Không tính GDTC & GDQP (có tính các môn Rèn nghề)'
    };
  }

  // 4. Suy luận theo tên ngành kỹ thuật/công nghệ hoặc quy mô tín chỉ (>= 150 TC chuẩn là Kỹ sư)
  if (
    /kỹ thuật|ky thuat|công nghệ thực phẩm|nông nghiệp|chăn nuôi|cây trồng|lâm sinh|lâm học|bảo vệ thực vật|đổi mới sáng tạo|tài nguyên rừng|dược liệu/.test(majorName)
  ) {
    return {
      degreeType: 'engineer',
      degreeLabel: 'Kỹ sư',
      excludeRenNghe: false,
      creditRuleNote: 'Không tính GDTC & GDQP (có tính các môn Rèn nghề)'
    };
  }

  // 5. Kiểm tra theo tổng tín chỉ thực tế (bậc Kỹ sư >= 150 TC, Cử nhân thường 120-135 TC)
  if (Array.isArray(courses) && courses.length > 0) {
    const nonCondCredits = courses
      .filter((c) => !isGdtcCourse(c) && !isGdqpCourse(c))
      .reduce((sum, c) => sum + (Number(c.credits) || 0), 0);
    if (nonCondCredits >= 150) {
      return {
        degreeType: 'engineer',
        degreeLabel: 'Kỹ sư',
        excludeRenNghe: false,
        creditRuleNote: 'Không tính GDTC & GDQP (có tính các môn Rèn nghề)'
      };
    }
  }

  // Mặc định: Cử nhân
  return {
    degreeType: 'bachelor',
    degreeLabel: 'Cử nhân',
    excludeRenNghe: true,
    creditRuleNote: 'Không tính GDTC, GDQP và các môn Rèn nghề'
  };
}

/**
 * Xác định môn học có được tính vào tổng tín chỉ tích lũy / tốt nghiệp hay không.
 * @param {Object} course
 * @param {{ excludeRenNghe: boolean }} degreeInfo
 * @returns {{ countsTowardCredits: boolean, exclusionReason: 'gdtc'|'gdqp'|'ren_nghe'|null }}
 */
function evaluateCourseCreditEligibility(course, degreeInfo) {
  if (isGdtcCourse(course)) {
    return { countsTowardCredits: false, exclusionReason: 'gdtc' };
  }
  if (isGdqpCourse(course)) {
    return { countsTowardCredits: false, exclusionReason: 'gdqp' };
  }
  if (degreeInfo?.excludeRenNghe && isRenNgheCourse(course)) {
    return { countsTowardCredits: false, exclusionReason: 'ren_nghe' };
  }
  return { countsTowardCredits: true, exclusionReason: null };
}

/**
 * Xác định học kỳ cuối cùng cần hiển thị (từ Học kỳ 1 đến lúc học môn tốt nghiệp).
 * Không bao giờ cắt cứng ở kỳ 8 (hỗ trợ 7, 8, 9, 10+ học kỳ).
 */
function determineMaxCurriculumSemester(courses = [], meta = {}) {
  let maxAssignedSem = 0;
  let maxGradSem = 0;

  for (const c of courses || []) {
    const sem = parseInt(c.semester, 10) || 0;
    if (sem >= 1 && sem <= 14) {
      if (sem > maxAssignedSem) maxAssignedSem = sem;
      if (isGraduationCourse(c) && sem > maxGradSem) maxGradSem = sem;
    }
  }

  if (maxGradSem > 0) {
    return Math.max(maxGradSem, maxAssignedSem);
  }
  if (maxAssignedSem > 0) {
    return maxAssignedSem;
  }

  const dbSems = parseInt(meta.totalSemesters, 10) || 0;
  if (dbSems >= 4 && dbSems <= 12) return dbSems;

  const durationYears = Number(meta.durationYears || 0);
  if (durationYears >= 5) return 10;
  if (durationYears >= 4.5) return 9;
  return 8;
}

/**
 * Tính tổng tín chỉ chuẩn tốt nghiệp và tín chỉ tích lũy theo đúng quy tắc Cử nhân vs Kỹ sư/Thú y.
 * Khử trùng lặp theo mã học phần (courseCode) để tránh cộng đúp môn học lại hoặc bản ghi trùng.
 *
 * @param {Array} curriculumCourses - Danh sách môn thuộc khung CTĐT (đã phân kỳ 1..N hoặc MasterCurriculum)
 * @param {Array} mergedCourses - Danh sách môn đã ghép với bảng điểm (có trường status)
 * @param {{ excludeRenNghe: boolean }} degreeInfo
 */
function calculateCurriculumCredits(curriculumCourses = [], mergedCourses = [], degreeInfo = { excludeRenNghe: false }) {
  const seenTotalCodes = new Set();
  let totalCredits = 0;
  let totalCountedCourses = 0;
  let excludedGdtcGdqpCredits = 0;
  let excludedRenNgheCredits = 0;

  for (const c of curriculumCourses) {
    if (c.isOrganized === false) continue;
    const code = String(c.courseCode || '').toUpperCase().trim();
    const dedupeKey = code || `${normalizeText(c.courseName)}|${c.semester || 0}`;
    if (seenTotalCodes.has(dedupeKey)) continue;
    seenTotalCodes.add(dedupeKey);

    const credits = Math.max(0, Number(c.credits) || 0);
    const { countsTowardCredits, exclusionReason } = evaluateCourseCreditEligibility(c, degreeInfo);

    if (countsTowardCredits) {
      totalCredits += credits;
      totalCountedCourses += 1;
    } else if (exclusionReason === 'ren_nghe') {
      excludedRenNgheCredits += credits;
    } else {
      excludedGdtcGdqpCredits += credits;
    }
  }

  const seenPassedCodes = new Set();
  let passedCredits = 0;
  let passedCountedCourses = 0;

  for (const c of mergedCourses) {
    if (c.status !== 'passed') continue;
    const code = String(c.courseCode || '').toUpperCase().trim();
    const dedupeKey = code || normalizeText(c.courseName);
    if (seenPassedCodes.has(dedupeKey)) continue;
    seenPassedCodes.add(dedupeKey);

    const { countsTowardCredits } = evaluateCourseCreditEligibility(c, degreeInfo);
    if (!countsTowardCredits) continue;

    passedCredits += Math.max(0, Number(c.credits) || 0);
    passedCountedCourses += 1;
  }

  const progressPercent =
    totalCredits > 0 ? Math.min(100, Math.round((passedCredits / totalCredits) * 100)) : 0;

  return {
    totalCredits,
    totalCountedCourses,
    passedCredits,
    passedCountedCourses,
    excludedGdtcGdqpCredits,
    excludedRenNgheCredits,
    progressPercent
  };
}

module.exports = {
  isGdtcCourse,
  isGdqpCourse,
  isRenNgheCourse,
  isGraduationCourse,
  classifyDegreeProgram,
  evaluateCourseCreditEligibility,
  determineMaxCurriculumSemester,
  calculateCurriculumCredits
};
