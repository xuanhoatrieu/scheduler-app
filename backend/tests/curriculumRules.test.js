const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isGdtcCourse,
  isGdqpCourse,
  isRenNgheCourse,
  isGraduationCourse,
  classifyDegreeProgram,
  evaluateCourseCreditEligibility,
  determineMaxCurriculumSemester,
  calculateCurriculumCredits
} = require('../utils/curriculumRules');

test('curriculumRules: nhận diện chính xác GDTC, GDQP, Rèn nghề và Môn tốt nghiệp', () => {
  assert.equal(isGdtcCourse({ courseCode: 'CB701001', courseName: 'Bóng chuyền 1' }), true);
  assert.equal(isGdtcCourse({ courseCode: 'TC101', courseName: 'Giáo dục thể chất 1', kienThucId: 8 }), true);
  assert.equal(isGdqpCourse({ courseCode: 'GDQP01', courseName: 'Giáo dục quốc phòng và an ninh' }), true);
  assert.equal(isGdqpCourse({ courseCode: 'QP102', courseName: 'Quốc phòng', kienThucId: 9 }), true);
  assert.equal(isRenNgheCourse({ courseCode: 'TAF522', courseName: 'Rèn nghề 2: Kỹ thuật phân tích thực phẩm' }), true);
  assert.equal(isRenNgheCourse({ courseCode: 'SBT413', courseName: 'Kỹ năng viết báo cáo', kienThucId: 15 }), true);
  assert.equal(isGraduationCourse({ courseCode: 'VME906', courseName: 'Thực tập tốt nghiệp' }), true);
  assert.equal(isGraduationCourse({ courseCode: 'KL999', courseName: 'Khóa luận', Mon_khoa_luan: true }), true);
  assert.equal(isRenNgheCourse({ courseCode: 'IT101', courseName: 'Lập trình cơ bản' }), false);
});

test('curriculumRules: phân loại chính xác Cử nhân vs Kỹ sư vs Bác sĩ Thú y', () => {
  // Cử nhân: Kinh tế nông nghiệp (7620115) -> loại Rèn nghề
  const bachelor = classifyDegreeProgram({
    majorCode: '7620115',
    majorName: 'Kinh tế nông nghiệp',
    className: 'KTNN 56',
    durationYears: 4
  });
  assert.equal(bachelor.degreeType, 'bachelor');
  assert.equal(bachelor.excludeRenNghe, true);

  // Cử nhân: Quản lý thông tin (7320205), Công nghệ sinh học (7420201) -> loại Rèn nghề
  assert.equal(classifyDegreeProgram({ majorCode: '7320205', majorName: 'Quản lý Thông tin' }).excludeRenNghe, true);
  assert.equal(classifyDegreeProgram({ majorCode: '7420201', majorName: 'Công nghệ sinh học' }).excludeRenNghe, true);

  // Kỹ sư: Công nghệ thực phẩm (7540101), CN&ĐMST (7480201) -> CÓ tính Rèn nghề
  const eng1 = classifyDegreeProgram({ majorCode: '7540101', majorName: 'Công nghệ thực phẩm', durationYears: 4 });
  assert.equal(eng1.degreeType, 'engineer');
  assert.equal(eng1.excludeRenNghe, false);

  const eng2 = classifyDegreeProgram({ majorCode: '7480201', majorName: 'Công nghệ và đổi mới sáng tạo', isTechnical: true });
  assert.equal(eng2.degreeType, 'engineer');
  assert.equal(eng2.excludeRenNghe, false);

  // Bác sĩ Thú y (7640101, 5 năm / 9-10 kỳ) -> CÓ tính Rèn nghề
  const vet = classifyDegreeProgram({ majorCode: '7640101', majorName: 'Thú Y', className: 'TY 56N01', durationYears: 5 });
  assert.equal(vet.degreeType, 'vet');
  assert.equal(vet.excludeRenNghe, false);
});

test('curriculumRules: Ngành Cử nhân KHÔNG tính GDTC, GDQP và các môn Rèn nghề vào tổng tín chỉ', () => {
  const degreeInfo = classifyDegreeProgram({ majorCode: '7620115', majorName: 'Kinh tế nông nghiệp' });
  const baseCourses = [
    { courseCode: 'CB701001', courseName: 'Bóng chuyền 1', credits: 1, semester: 1 },
    { courseCode: 'GDQP01', courseName: 'Giáo dục quốc phòng', credits: 8, semester: 1 },
    { courseCode: 'RN01', courseName: 'Rèn nghề 1: Kỹ năng kinh tế', credits: 2, semester: 3 },
    { courseCode: 'RN02', courseName: 'Rèn nghề 2: Phân tích thị trường', credits: 3, semester: 5 },
    { courseCode: 'KT101', courseName: 'Kinh tế vi mô', credits: 3, semester: 1 },
    { courseCode: 'KT901', courseName: 'Thực tập tốt nghiệp', credits: 10, semester: 7 }
  ];
  const mergedCourses = [
    { ...baseCourses[0], status: 'passed' }, // GDTC -> không tính
    { ...baseCourses[1], status: 'passed' }, // GDQP -> không tính
    { ...baseCourses[2], status: 'passed' }, // Rèn nghề -> không tính cho Cử nhân
    { ...baseCourses[4], status: 'passed' }, // KT101 (3 TC) -> tính
    { ...baseCourses[5], status: 'not_started' }
  ];

  const eligRN = evaluateCourseCreditEligibility(baseCourses[2], degreeInfo);
  assert.equal(eligRN.countsTowardCredits, false);
  assert.equal(eligRN.exclusionReason, 'ren_nghe');

  const stats = calculateCurriculumCredits(baseCourses, mergedCourses, degreeInfo);
  assert.equal(stats.totalCredits, 13); // Chỉ KT101 (3) + KT901 (10)
  assert.equal(stats.passedCredits, 3); // Chỉ KT101 (3)
  assert.equal(stats.excludedGdtcGdqpCredits, 9); // 1 + 8
  assert.equal(stats.excludedRenNgheCredits, 5); // 2 + 3
  assert.equal(stats.progressPercent, 23); // 3 / 13 = 23%
});

test('curriculumRules: Ngành Kỹ sư và Thú y CHỈ không tính GDTC và GDQP (CÓ tính Rèn nghề)', () => {
  const engineerInfo = classifyDegreeProgram({ majorCode: '7540101', majorName: 'Công nghệ thực phẩm' });
  const vetInfo = classifyDegreeProgram({ majorCode: '7640101', majorName: 'Thú Y', durationYears: 5 });

  const baseCourses = [
    { courseCode: 'CB701001', courseName: 'Cầu lông', credits: 1, semester: 1 },
    { courseCode: 'GDQP01', courseName: 'Giáo dục quốc phòng', credits: 8, semester: 1 },
    { courseCode: 'TAF522', courseName: 'Rèn nghề 2: Kỹ thuật phân tích thực phẩm', credits: 2, semester: 4 },
    { courseCode: 'SPQ523', courseName: 'Rèn nghề 3: Quản lý chất lượng', credits: 3, semester: 6 },
    { courseCode: 'TP101', courseName: 'Hóa sinh thực phẩm', credits: 3, semester: 2 },
    { courseCode: 'TP901', courseName: 'Thực tập tốt nghiệp', credits: 10, semester: 9 }
  ];
  const mergedCourses = [
    { ...baseCourses[0], status: 'passed' }, // GDTC -> không tính
    { ...baseCourses[1], status: 'passed' }, // GDQP -> không tính
    { ...baseCourses[2], status: 'passed' }, // Rèn nghề 2 (2 TC) -> CÓ tính
    { ...baseCourses[4], status: 'passed' }, // TP101 (3 TC) -> CÓ tính
    { ...baseCourses[5], status: 'not_started' }
  ];

  for (const deg of [engineerInfo, vetInfo]) {
    const eligRN = evaluateCourseCreditEligibility(baseCourses[2], deg);
    assert.equal(eligRN.countsTowardCredits, true);
    assert.equal(eligRN.exclusionReason, null);

    const stats = calculateCurriculumCredits(baseCourses, mergedCourses, deg);
    assert.equal(stats.totalCredits, 18); // 2 + 3 + 3 + 10 = 18 TC (CÓ tính 5 TC Rèn nghề)
    assert.equal(stats.passedCredits, 5); // 2 + 3 = 5 TC
    assert.equal(stats.excludedGdtcGdqpCredits, 9);
    assert.equal(stats.excludedRenNgheCredits, 0);
  }
});

test('curriculumRules: determineMaxCurriculumSemester lấy đầy đủ kỳ 1 đến kỳ tốt nghiệp (7, 8, 9, 10 kỳ)', () => {
  // Cử nhân 7 kỳ (tốt nghiệp ở HK 7)
  assert.equal(
    determineMaxCurriculumSemester([
      { semester: 1, courseName: 'Triết học' },
      { semester: 7, courseName: 'Thực tập tốt nghiệp' }
    ]),
    7
  );

  // Thú y 9 kỳ (KHÔNG bị cắt cứng ở kỳ 8!)
  assert.equal(
    determineMaxCurriculumSemester([
      { semester: 1, courseName: 'Giải phẫu động vật' },
      { semester: 8, courseName: 'Bệnh truyền nhiễm' },
      { semester: 9, courseName: 'Thực tập tốt nghiệp' }
    ]),
    9
  );

  // Thú y 10 kỳ
  assert.equal(
    determineMaxCurriculumSemester([
      { semester: 1, courseName: 'Môn 1' },
      { semester: 10, courseName: 'Khóa luận tốt nghiệp' }
    ]),
    10
  );
});
