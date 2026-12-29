process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  classifyEducationLevel,
  mapQldgLoaiToMetadata,
  isUserEligibleForCampaign,
  evaluateResponseQuality,
  buildAnonymousResponsePayload,
  parseImportedTemplatePayload,
  applyCourseGradeSurveyLocks
} = require('../utils/surveyRules');

test('surveyRules: phân loại chính xác Đại học vs Sau đại học (Thạc sĩ / Tiến sĩ / CTTT SĐH)', () => {
  assert.equal(classifyEducationLevel({ ID_he: 4, Ma_he: 'DHCQ', Ten_he: 'Đại học chính quy', isDoi_tuong_SDH: false }), 'undergraduate');
  assert.equal(classifyEducationLevel({ ID_he: 6, Ma_he: 'DTTX', Ten_he: 'Đào tạo từ xa' }), 'undergraduate');
  assert.equal(classifyEducationLevel({ ID_he: 8, Ma_he: 'CTTTĐH', Ten_he: 'CTTT (ĐH)' }), 'undergraduate');
  assert.equal(classifyEducationLevel({ ID_he: 3, Ma_he: 'THACSI', Ten_he: 'Thạc sĩ', isDoi_tuong_SDH: true }), 'postgraduate');
  assert.equal(classifyEducationLevel({ ID_he: 5, Ma_he: 'TIENSI', Ten_he: 'Tiến sĩ', NghienCuuSinh: true }), 'postgraduate');
  assert.equal(classifyEducationLevel({ ID_he: 11, Ma_he: 'CTTTSĐH', Ten_he: 'CTTT (SĐH)' }), 'postgraduate');
});

test('surveyRules: ánh xạ chính xác các loại phiếu QLDG của trường (ĐH vs SĐH vs GV vs CBVC)', () => {
  const m14 = mapQldgLoaiToMetadata({ ID: 14, Loai_danh_gia: 'Khảo sát học phần', Sinh_vien: true, IsKhaoSatMonHoc: true });
  assert.equal(m14.audienceType, 'student');
  assert.equal(m14.educationLevelScope, 'undergraduate');
  assert.equal(m14.scopeType, 'course_evaluation');

  const m21 = mapQldgLoaiToMetadata({ ID: 21, Loai_danh_gia: 'PHIẾU KHẢO SÁT HỌC VIÊN CAO HỌC', Sinh_vien: true });
  assert.equal(m21.audienceType, 'postgraduate');
  assert.equal(m21.educationLevelScope, 'postgraduate');
  assert.deepEqual(m21.allowedHeIds, [3, 5, 11]);

  const m13 = mapQldgLoaiToMetadata({ ID: 13, Loai_danh_gia: 'PHIẾU KHẢO SÁT GIẢNG VIÊN', Giang_vien: true, Can_bo: true });
  assert.equal(m13.audienceType, 'lecturer');

  const m12 = mapQldgLoaiToMetadata({ ID: 12, Loai_danh_gia: 'PHIẾU KHẢO SÁT CÁN BỘ QUẢN LÝ - CHUYÊN VIÊN', Giang_vien: false, Can_bo: true });
  assert.equal(m12.audienceType, 'staff');
});

test('surveyRules: lọc chặt ĐÚNG ĐỐI TƯỢNG & ĐÚNG HỆ ĐÀO TẠO (SV ĐH không thấy phiếu SĐH và ngược lại)', () => {
  const now = new Date('2026-12-23T10:00:00Z');
  const campDH = {
    status: 'active',
    audienceType: 'student',
    educationLevelScope: 'undergraduate',
    startAt: '2026-12-01T00:00:00Z',
    endAt: '2027-01-30T00:00:00Z'
  };
  const campSDH = {
    status: 'active',
    audienceType: 'postgraduate',
    educationLevelScope: 'postgraduate',
    allowedHeIds: [3, 5, 11],
    startAt: '2026-12-01T00:00:00Z',
    endAt: '2027-01-30T00:00:00Z'
  };
  const campGV = {
    status: 'active',
    audienceType: 'lecturer',
    educationLevelScope: 'all',
    startAt: '2026-12-01T00:00:00Z',
    endAt: '2027-01-30T00:00:00Z'
  };
  const campCBVC = {
    status: 'active',
    audienceType: 'staff',
    educationLevelScope: 'all',
    startAt: '2026-12-01T00:00:00Z',
    endAt: '2027-01-30T00:00:00Z'
  };

  const svDH = { role: 'student', heId: 4, educationLevel: 'undergraduate', cohort: 56 };
  const hvSDH = { role: 'student', heId: 3, educationLevel: 'postgraduate', cohort: 32 };
  const gv = { role: 'lecturer', isGiangVien: true };
  const cb = { role: 'lecturer', isGiangVien: false };

  // SV Đại học chỉ thấy phiếu ĐH
  assert.equal(isUserEligibleForCampaign(svDH, campDH, now), true);
  assert.equal(isUserEligibleForCampaign(svDH, campSDH, now), false);
  assert.equal(isUserEligibleForCampaign(svDH, campGV, now), false);

  // Học viên SĐH chỉ thấy phiếu SĐH
  assert.equal(isUserEligibleForCampaign(hvSDH, campSDH, now), true);
  assert.equal(isUserEligibleForCampaign(hvSDH, campDH, now), false);

  // Giảng viên vs Cán bộ phục vụ/Chuyên viên tách biệt
  assert.equal(isUserEligibleForCampaign(gv, campGV, now), true);
  assert.equal(isUserEligibleForCampaign(gv, campCBVC, now), false);
  assert.equal(isUserEligibleForCampaign(cb, campCBVC, now), true);
  assert.equal(isUserEligibleForCampaign(cb, campGV, now), false);
});

test('surveyRules: ẩn danh 2 lớp & phát hiện phiếu tích bừa (straightline / quá nhanh)', () => {
  const questions = Array.from({ length: 10 }, (_, i) => ({
    id: `q-${i + 1}`,
    questionCode: `C${i + 1}`,
    questionType: 'likert_5',
    isRequired: true,
    isScored: true
  }));

  const answersFast = questions.map((q) => ({ questionId: q.id, value: '5', score: 5 }));
  const fastEval = evaluateResponseQuality({ answers: answersFast, questions, durationSeconds: 4 });
  assert.equal(fastEval.qualityFlag, 'suspect_fast');
  assert.equal(fastEval.avgScore, 5);

  const straightEval = evaluateResponseQuality({ answers: answersFast, questions, durationSeconds: 15 });
  assert.equal(straightEval.qualityFlag, 'suspect_straightline');

  const validAnswers = questions.map((q, idx) => ({ questionId: q.id, value: String(idx % 2 === 0 ? 4 : 5), score: idx % 2 === 0 ? 4 : 5 }));
  const validEval = evaluateResponseQuality({ answers: validAnswers, questions, durationSeconds: 45 });
  assert.equal(validEval.qualityFlag, 'valid');
  assert.equal(validEval.avgScore, 4.5);

  // Payload ghi SurveyResponses TUYỆT ĐỐI không chứa userId/username/studentCode
  const anon = buildAnonymousResponsePayload({
    campaignId: 'c-1',
    templateId: 't-1',
    targetKey: 'mon_123',
    targetType: 'course_section',
    targetName: 'Kinh tế vi mô',
    respondentGroup: 'undergraduate',
    answersJson: validEval.normalizedAnswers,
    avgScore: validEval.avgScore,
    durationSeconds: 45,
    qualityFlag: validEval.qualityFlag
  });
  assert.equal('userId' in anon, false);
  assert.equal('username' in anon, false);
  assert.equal('studentCode' in anon, false);
});

test('surveyRules: parse import bộ câu hỏi từ CSV và JSON chuẩn xác', () => {
  const csv = [
    'sectionTitle,questionCode,questionText,questionType,options,isRequired,isScored',
    'I. Giảng dạy,I.1,"Giảng viên chuẩn bị bài giảng tốt, đúng đề cương",likert_5,,true,true',
    'II. Góp ý,II.1,Ý kiến đóng góp thêm cho học phần,text,,false,false'
  ].join('\n');

  const parsed = parseImportedTemplatePayload({
    code: 'KH_SDH_HP_2026',
    title: 'Phiếu đánh giá học phần Sau đại học (Import)',
    audienceType: 'postgraduate',
    scopeType: 'course_evaluation',
    csvText: csv
  });

  assert.equal(parsed.code, 'KH_SDH_HP_2026');
  assert.equal(parsed.educationLevelScope, 'postgraduate');
  assert.equal(parsed.questions.length, 2);
  assert.equal(parsed.questions[0].questionText, 'Giảng viên chuẩn bị bài giảng tốt, đúng đề cương');
  assert.equal(parsed.questions[0].optionsJson.length, 5);
  assert.equal(parsed.questions[1].questionType, 'text');
  assert.equal(parsed.questions[1].isRequired, false);
});

test('surveySeeder: mẫu phiếu chính thức TUAF_HP_DH_2026 có đủ 16 câu (13 Likert 5 mức + 3 câu góp ý mở)', () => {
  const { TUAF_COURSE_SURVEY_TEMPLATE_DEF } = require('../services/surveySeeder');
  assert.equal(TUAF_COURSE_SURVEY_TEMPLATE_DEF.code, 'TUAF_HP_DH_2026');
  assert.equal(TUAF_COURSE_SURVEY_TEMPLATE_DEF.audienceType, 'student');
  assert.equal(TUAF_COURSE_SURVEY_TEMPLATE_DEF.educationLevelScope, 'undergraduate');
  assert.equal(TUAF_COURSE_SURVEY_TEMPLATE_DEF.scopeType, 'course_evaluation');
  assert.equal(TUAF_COURSE_SURVEY_TEMPLATE_DEF.questions.length, 16);

  const scored = TUAF_COURSE_SURVEY_TEMPLATE_DEF.questions.filter((q) => q.isScored);
  const openText = TUAF_COURSE_SURVEY_TEMPLATE_DEF.questions.filter((q) => q.questionType === 'text');
  assert.equal(scored.length, 13);
  assert.equal(openText.length, 3);
  assert.equal(scored[0].optionsJson.length, 5);
  assert.equal(openText.map((q) => q.questionCode).join(','), '14,15,16');
});

test('surveyRules: applyCourseGradeSurveyLocks che điểm môn chưa khảo sát và mở khóa môn đã khảo sát trên /grades/all', () => {
  const groups = [
    {
      semester: 'HocKy1',
      schoolYear: '2026-2027',
      courses: [
        { courseCode: 'CS101', courseName: 'Tin học đại cương', credits: 3, processGrade: 9, midtermGrade: 8, finalGrade: 8.5, totalGrade10: 8.5, totalGrade4: 4.0, letterGrade: 'A' },
        { courseCode: 'EC201', courseName: 'Kinh tế vi mô', credits: 3, processGrade: 8, midtermGrade: 7, finalGrade: 7.5, totalGrade10: 7.5, totalGrade4: 3.0, letterGrade: 'B' }
      ]
    },
    {
      semester: 'HocKy2',
      schoolYear: '2025-2026',
      courses: [
        { courseCode: 'CS101', courseName: 'Tin học đại cương', credits: 3, totalGrade10: 9.0, totalGrade4: 4.0, letterGrade: 'A' }
      ]
    }
  ];

  const pendingSurveys = {
    campaigns: [
      {
        id: 'camp-1',
        title: 'Khảo sát HK1 2026-2027',
        enforcementMode: 'lock_course_grade',
        scopeType: 'course_evaluation',
        semester: 1,
        schoolYear: '2026-2027',
        targets: [
          { targetKey: 'mon_1', targetName: 'Tin học đại cương', completed: false, metaJson: { courseCode: 'CS101', courseName: 'Tin học đại cương', semester: 1, schoolYear: '2026-2027' } },
          { targetKey: 'mon_2', targetName: 'Kinh tế vi mô', completed: true, metaJson: { courseCode: 'EC201', courseName: 'Kinh tế vi mô', semester: 1, schoolYear: '2026-2027' } }
        ]
      }
    ]
  };

  const { groups: masked, lockedCoursesCount } = applyCourseGradeSurveyLocks(groups, pendingSurveys);
  assert.equal(lockedCoursesCount, 1);

  // Môn chưa khảo sát ở HK1 2026-2027 bị khóa và che điểm
  const cs101 = masked[0].courses[0];
  assert.equal(cs101.surveyLocked, true);
  assert.equal(cs101.totalGrade10, null);
  assert.equal(cs101.letterGrade, null);
  assert.equal(cs101.surveyCampaignId, 'camp-1');

  // Môn đã khảo sát mở khóa bình thường
  const ec201 = masked[0].courses[1];
  assert.equal(ec201.surveyLocked, false);
  assert.equal(ec201.totalGrade10, 7.5);
  assert.equal(ec201.letterGrade, 'B');

  // Cùng mã môn ở học kỳ khác KHÔNG bị ảnh hưởng
  const oldCs101 = masked[1].courses[0];
  assert.equal(oldCs101.surveyLocked, false);
  assert.equal(oldCs101.letterGrade, 'A');
});

test('surveySeeder: bảo toàn câu hỏi đã chỉnh sửa trên Admin Portal khi server restart (existingQCount > 0)', async () => {
  const { sequelize } = require('../config/db');
  const SurveyTemplate = require('../models/SurveyTemplate');
  const SurveyQuestion = require('../models/SurveyQuestion');
  const { seedInitialSurveys } = require('../services/surveySeeder');

  const origTx = sequelize.transaction;
  const origFindOrCreate = SurveyTemplate.findOrCreate;
  const origCount = SurveyQuestion.count;
  const origDestroy = SurveyQuestion.destroy;
  const origBulkCreate = SurveyQuestion.bulkCreate;

  let destroyCalled = false;
  let bulkCreateCalled = false;
  let updateCalled = false;

  try {
    sequelize.transaction = async (fn) => fn({});
    SurveyTemplate.findOrCreate = async () => [
      { id: 'tpl-1', update: async () => { updateCalled = true; } },
      false
    ];
    SurveyQuestion.count = async () => 18; // Giả lập Admin đã thêm 2 câu (18 != 16)
    SurveyQuestion.destroy = async () => { destroyCalled = true; };
    SurveyQuestion.bulkCreate = async () => { bulkCreateCalled = true; };

    await seedInitialSurveys({ createDefaultTestCampaign: false });
    assert.equal(updateCalled, false);
    assert.equal(destroyCalled, false);
    assert.equal(bulkCreateCalled, false);
  } finally {
    sequelize.transaction = origTx;
    SurveyTemplate.findOrCreate = origFindOrCreate;
    SurveyQuestion.count = origCount;
    SurveyQuestion.destroy = origDestroy;
    SurveyQuestion.bulkCreate = origBulkCreate;
  }
});

test('server boot smoke: nạp được đầy đủ các routes & middleware trọng yếu (không thiếu module)', () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  const { surveyRouter, surveyAdminRouter } = require('../routes/surveyRoutes');
  const adminRoutes = require('../routes/adminRoutes');
  const scheduleRoutes = require('../routes/schedule');
  const lecturerRoutes = require('../routes/lecturer');
  const { oneStopRouter } = require('../routes/oneStopRoutes');
  assert.equal(typeof surveyRouter, 'function');
  assert.equal(typeof surveyAdminRouter, 'function');
  assert.equal(typeof adminRoutes, 'function');
  assert.equal(typeof scheduleRoutes, 'function');
  assert.equal(typeof lecturerRoutes, 'function');
  assert.equal(typeof oneStopRouter, 'function');
});
