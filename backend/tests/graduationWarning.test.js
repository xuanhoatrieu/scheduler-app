process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluateStudentGraduationRisk,
  dispatchGraduationWarnings
} = require('../services/graduationWarningService');

test('graduationWarning: SV Cử nhân nợ môn F + thiếu chuẩn đầu ra + thiếu tín chỉ (trừ Rèn nghề) -> high_risk', () => {
  const curriculumCourses = [
    { courseCode: 'KT101', courseName: 'Kinh tế vi mô', credits: 3, semester: 1 },
    { courseCode: 'KT102', courseName: 'Kinh tế vĩ mô', credits: 3, semester: 2 },
    { courseCode: 'RN01', courseName: 'Rèn nghề 1: Kỹ năng kinh tế', credits: 5, semester: 4 },
    { courseCode: 'KT901', courseName: 'Thực tập tốt nghiệp', credits: 10, semester: 7 },
    { courseCode: 'KT301', courseName: 'Quản trị dự án', credits: 30, semester: 5 }
  ];
  // 2 môn điểm F chưa trả nợ + CPA < 2.0 + chưa đạt GDTC/GDQP/Tin học/Ngoại ngữ
  const grades = [
    { courseCode: 'KT101', courseName: 'Kinh tế vi mô', credits: 3, letterGrade: 'F', totalGrade4: 0 },
    { courseCode: 'KT102', courseName: 'Kinh tế vĩ mô', credits: 3, letterGrade: 'F', totalGrade4: 0 },
    { courseCode: 'RN01', courseName: 'Rèn nghề 1: Kỹ năng kinh tế', credits: 5, letterGrade: 'A', totalGrade4: 4.0 }
  ];

  const ev = evaluateStudentGraduationRisk({
    student: { studentCode: 'DTC001', studentName: 'Nguyễn Văn A', studentClass: 'KTNN 56' },
    programMeta: { majorCode: '7620115', majorName: 'Kinh tế nông nghiệp', cohort: 56, facultyName: 'Khoa Kinh tế' },
    curriculumCourses,
    grades
  });

  assert.equal(ev.degreeType, 'bachelor');
  // Tổng TC Cử nhân KHÔNG tính 5 TC Rèn nghề: 3 + 3 + 10 + 30 = 46 TC; passedCredits = 0 (RN không tính!)
  assert.equal(ev.totalCreditsRequired, 46);
  assert.equal(ev.passedCredits, 0);
  assert.equal(ev.failedCoursesCount, 2);
  assert.equal(ev.riskLevel, 'high_risk');
  assert.ok(ev.missingStandards.length === 4);
});

test('graduationWarning: SV Kỹ sư đã học lại đạt môn F cũ & đạt 4 chuẩn đầu ra -> safe', () => {
  const curriculumCourses = [
    { courseCode: 'TP101', courseName: 'Hóa sinh', credits: 3, semester: 1 },
    { courseCode: 'TAF522', courseName: 'Rèn nghề 2: Phân tích thực phẩm', credits: 5, semester: 4 },
    { courseCode: 'TP901', courseName: 'Thực tập tốt nghiệp', credits: 10, semester: 8 },
    { courseCode: 'NN703008', courseName: 'Tin học đại cương', credits: 3, semester: 1 },
    { courseCode: 'ENG121', courseName: 'Tiếng Anh 1', credits: 2, semester: 1 },
    { courseCode: 'ENG122', courseName: 'Tiếng Anh 2', credits: 2, semester: 2 },
    { courseCode: 'ENG123', courseName: 'Tiếng Anh 3', credits: 2, semester: 3 },
    // GDTC + GDQP có trong khung nhưng KHÔNG tính vào tổng tín chỉ tích lũy
    { courseCode: 'CB701001', courseName: 'Bóng chuyền 1', credits: 1, semester: 1 },
    { courseCode: 'GDQP01', courseName: 'Giáo dục quốc phòng', credits: 8, semester: 2 }
  ];
  const grades = [
    // Từng F môn TP101 nhưng đã học lại đạt B -> KHÔNG tính là nợ F!
    { courseCode: 'TP101', courseName: 'Hóa sinh', credits: 3, letterGrade: 'F', totalGrade4: 0 },
    { courseCode: 'TP101', courseName: 'Hóa sinh', credits: 3, letterGrade: 'B', totalGrade4: 3.0 },
    { courseCode: 'TAF522', courseName: 'Rèn nghề 2: Phân tích thực phẩm', credits: 5, letterGrade: 'A', totalGrade4: 4.0 },
    { courseCode: 'TP901', courseName: 'Thực tập tốt nghiệp', credits: 10, letterGrade: 'A', totalGrade4: 4.0 },
    // Đủ 4 chuẩn đầu ra
    { courseCode: 'CB701001', courseName: 'Bóng chuyền 1', credits: 1, letterGrade: 'B', totalGrade4: 3.0 },
    { courseCode: 'CB701002', courseName: 'Bóng chuyền 2', credits: 1, letterGrade: 'B', totalGrade4: 3.0 },
    { courseCode: 'CB701003', courseName: 'Cầu lông', credits: 1, letterGrade: 'B', totalGrade4: 3.0 },
    { courseCode: 'GDQP01', courseName: 'Giáo dục quốc phòng', credits: 8, letterGrade: 'B', totalGrade4: 3.0 },
    { courseCode: 'NN703008', courseName: 'Tin học đại cương', credits: 3, letterGrade: 'B', totalGrade4: 3.0 },
    { courseCode: 'ENG121', courseName: 'Tiếng Anh 1', credits: 2, letterGrade: 'C', totalGrade4: 2.0 },
    { courseCode: 'ENG122', courseName: 'Tiếng Anh 2', credits: 2, letterGrade: 'B', totalGrade4: 3.0 },
    { courseCode: 'ENG123', courseName: 'Tiếng Anh 3', credits: 2, letterGrade: 'A', totalGrade4: 4.0 }
  ];

  const ev = evaluateStudentGraduationRisk({
    student: { studentCode: 'DTC002', studentName: 'Trần Thị B', studentClass: 'CNTP 56' },
    programMeta: { majorCode: '7540101', majorName: 'Công nghệ thực phẩm', cohort: 56 },
    curriculumCourses,
    grades
  });

  assert.equal(ev.degreeType, 'engineer');
  // Kỹ sư CÓ tính 5 TC Rèn nghề, KHÔNG tính GDTC/GDQP -> 3 + 5 + 10 + 3 + 2 + 2 + 2 = 27 TC
  assert.equal(ev.totalCreditsRequired, 27);
  assert.equal(ev.passedCredits, 27);
  assert.equal(ev.failedCoursesCount, 0);
  assert.equal(ev.missingStandards.length, 0);
  assert.equal(ev.riskLevel, 'safe');
});

test('dispatchGraduationWarnings: gửi đồng thời tới cả 3 đối tượng (SV + GVCN + Ban Chủ nhiệm Khoa)', async () => {
  const pushes = [];
  const homeroomLogs = [];
  const emails = [];

  const res = await dispatchGraduationWarnings({
    evaluations: [
      {
        studentCode: 'DTC001',
        studentName: 'Nguyễn Văn A',
        studentClass: 'KTNN 56',
        facultyName: 'Khoa Kinh tế',
        passedCredits: 90,
        totalCreditsRequired: 126,
        cpa: 1.85,
        failedCoursesCount: 2,
        riskLevel: 'high_risk',
        recommendations: ['Đăng ký học lại ngay 2 môn điểm F']
      }
    ],
    gvcnByClass: {
      'KTNN 56': { userId: 'gvcn-1', tuafLecturerId: 'id-cb-1' }
    },
    facultyLeaders: [
      {
        facultyName: 'Khoa Kinh tế',
        leaderUserId: 'dean-1',
        leaderEmail: 'truongkhoa.kt@tuaf.edu.vn',
        isActive: true
      }
    ],
    deps: {
      User: { findAll: async () => [{ id: 'stu-1', username: 'DTC001', role: 'student' }] },
      DeviceToken: { findAll: async ({ where }) => [{ token: `ExponentPushToken[tok_${where.userId}]` }] },
      NotificationOutbox: {
        findOrCreate: async ({ defaults }) => {
          pushes.push(defaults);
          return [defaults, true];
        }
      },
      HomeroomNotification: {
        create: async (row) => {
          homeroomLogs.push(row);
          return row;
        }
      },
      createTransporter: () => ({
        sendMail: async (opts) => {
          emails.push(opts);
        }
      }),
      getConfig: () => 'hocvu@tuaf.edu.vn'
    }
  });

  assert.equal(res.studentPushes, 1);
  assert.equal(res.gvcnNotified, 1);
  assert.equal(res.facultyPushes, 1);
  assert.equal(res.facultyEmails, 1);
  assert.equal(pushes.length, 3);
  assert.equal(homeroomLogs.length, 1);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, 'truongkhoa.kt@tuaf.edu.vn');
});
