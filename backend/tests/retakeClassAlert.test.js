process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  classifyStudentGradesForRetake,
  matchCoursesForRetakeOrImprovement,
  matchFailedCoursesWithUpcomingClasses,
  selectMatchesForRetakePush,
  buildRetakeCoursePush,
  scanAndNotifyRetakeClasses
} = require('../services/retakeClassAlertService');

test('retakeClassAlert: chỉ báo các môn điểm F CHƯA học lại đạt trùng lớp dự kiến mở kỳ tới (tương thích ngược)', () => {
  const allGrades = [
    // Môn M01 bị F và CHƯA qua -> PHẢI báo
    { courseCode: 'M01', courseName: 'Giải tích 1', credits: 3, letterGrade: 'F', totalGrade4: 0 },
    // Môn M02 từng bị F nhưng đã học lại đạt C -> KHÔNG nằm trong nhóm F
    { courseCode: 'M02', courseName: 'Hóa đại cương', credits: 3, letterGrade: 'F', totalGrade4: 0 },
    { courseCode: 'M02', courseName: 'Hóa đại cương', credits: 3, letterGrade: 'C', totalGrade4: 2.0 },
    // Môn M03 bị F nhưng kỳ tới không mở lớp -> không báo
    { courseCode: 'M03', courseName: 'Chuyên đề đặc biệt', credits: 2, letterGrade: 'F', totalGrade4: 0 }
  ];

  const upcomingOpenCourses = [
    { kyDangKy: 155, heId: 4, hocKy: 2, namHoc: '2026-2027', courseCode: 'M01', courseName: 'Giải tích 1', openClassCount: 4 },
    { kyDangKy: 155, heId: 4, hocKy: 2, namHoc: '2026-2027', courseCode: 'M02', courseName: 'Hóa đại cương', openClassCount: 2 }
  ];

  const matches = matchFailedCoursesWithUpcomingClasses({ allGrades, upcomingOpenCourses, studentHeId: 4 });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].courseCode, 'M01');
  assert.equal(matches[0].openClassCount, 4);

  const push = buildRetakeCoursePush(matches);
  assert.ok(push.title.includes('HK2 2026-2027'));
  assert.ok(push.body.includes('Giải tích 1 (4 lớp)'));
});

test('retakeClassAlert: phân loại chuẩn quy chế — F học lại, CĐR (TA/Tin) < C cần học lại, D/D+/C học cải thiện, C+/B/A không gợi ý', () => {
  const allGrades = [
    { courseCode: 'M01', courseName: 'Giải tích 1', credits: 3, letterGrade: 'F', totalGrade4: 0 },
    // Tiếng Anh 1 bị D -> thuộc Chuẩn đầu ra cần >= C => Nhóm 1 (retake_standard)
    { courseCode: 'NN703011', courseName: 'Tiếng Anh 1', credits: 3, letterGrade: 'D', totalGrade4: 1.0 },
    // Môn thường bị D+ -> Nhóm 2 (improve_d)
    { courseCode: 'KT101', courseName: 'Kinh tế vi mô', credits: 3, letterGrade: 'D+', totalGrade4: 1.5 },
    // Môn thường bị C -> Nhóm 2 (improve_c)
    { courseCode: 'KT102', courseName: 'Nguyên lý kế toán', credits: 3, letterGrade: 'C', totalGrade4: 2.0 },
    // Môn từng bị D nhưng đã cải thiện lên B -> KHÔNG gợi ý nữa
    { courseCode: 'KT103', courseName: 'Marketing', credits: 3, letterGrade: 'D', totalGrade4: 1.0 },
    { courseCode: 'KT103', courseName: 'Marketing', credits: 3, letterGrade: 'B', totalGrade4: 3.0 },
    // Môn đạt C+ -> KHÔNG gợi ý
    { courseCode: 'KT104', courseName: 'Quản trị học', credits: 3, letterGrade: 'C+', totalGrade4: 2.5 }
  ];

  const { candidateMap } = classifyStudentGradesForRetake(allGrades);
  assert.equal(candidateMap.get('M01')?.suggestionType, 'retake_f');
  assert.equal(candidateMap.get('M01')?.category, 'required');
  assert.equal(candidateMap.get('NN703011')?.suggestionType, 'retake_standard');
  assert.equal(candidateMap.get('NN703011')?.category, 'required');
  assert.equal(candidateMap.get('KT101')?.suggestionType, 'improve_d');
  assert.equal(candidateMap.get('KT101')?.category, 'improve');
  assert.equal(candidateMap.get('KT102')?.suggestionType, 'improve_c');
  assert.equal(candidateMap.get('KT102')?.category, 'improve');
  assert.equal(candidateMap.has('KT103'), false);
  assert.equal(candidateMap.has('KT104'), false);
});

test('retakeClassAlert: lọc cứng theo hệ ID_he, loại trừ môn SV ĐÃ ĐĂNG KÝ, gom chi tiết lớp mở & hỗ trợ đợt ĐK nguyện vọng (ID_phan_loai = 5)', () => {
  const allGrades = [
    { courseCode: 'M01', courseName: 'Giải tích 1', credits: 3, letterGrade: 'F', totalGrade4: 0 },
    { courseCode: 'M02', courseName: 'Xác suất thống kê', credits: 3, letterGrade: 'F', totalGrade4: 0 },
    { courseCode: 'KT101', courseName: 'Kinh tế vi mô', credits: 3, letterGrade: 'D', totalGrade4: 1.0 },
    { courseCode: 'KT102', courseName: 'Nguyên lý kế toán', credits: 3, letterGrade: 'C', totalGrade4: 2.0 }
  ];

  const upcomingOpenCourses = [
    // Đúng hệ ĐHCQ (heId = 4), có 2 lớp cho M01 -> gom thành openClassCount=2, availableSeats=75
    { kyDangKy: 155, heId: 4, phanLoaiId: 1, hocKy: 2, namHoc: '2026-2027', courseCode: 'M01', courseName: 'Giải tích 1', idLopTc: 101, className: 'GT1_N01', startWeek: 23, endWeek: 33, classStartDate: '2027-01-18', classEndDate: '2027-04-04', maxStudents: 50, availableSeats: 45 },
    { kyDangKy: 155, heId: 4, phanLoaiId: 1, hocKy: 2, namHoc: '2026-2027', courseCode: 'M01', courseName: 'Giải tích 1', idLopTc: 102, className: 'GT1_N02', startWeek: 36, endWeek: 44, classStartDate: '2027-04-19', classEndDate: '2027-06-20', maxStudents: 40, availableSeats: 30 },
    // M02 SV ĐÃ ĐĂNG KÝ học rồi -> phải bị loại
    { kyDangKy: 155, heId: 4, phanLoaiId: 1, hocKy: 2, namHoc: '2026-2027', courseCode: 'M02', courseName: 'Xác suất thống kê', idLopTc: 103, className: 'XSTK_N01', startWeek: 23, endWeek: 33, classStartDate: '2027-01-18', maxStudents: 50, availableSeats: 50 },
    // KT101 đúng hệ ĐHCQ
    { kyDangKy: 155, heId: 4, phanLoaiId: 1, hocKy: 2, namHoc: '2026-2027', courseCode: 'KT101', courseName: 'Kinh tế vi mô', idLopTc: 104, className: 'KTVM_N01', startWeek: 23, endWeek: 33, classStartDate: '2027-01-18', maxStudents: 60, availableSeats: 60 },
    // KT102 chỉ mở ở ĐTTX (heId = 6) -> SV ĐHCQ (heId = 4) KHÔNG được thấy!
    { kyDangKy: 166, heId: 6, phanLoaiId: 1, hocKy: 1, namHoc: '2026-2027', courseCode: 'KT102', courseName: 'Nguyên lý kế toán', idLopTc: 201, className: 'NLKT_DTTX', startWeek: 1, endWeek: 15, classStartDate: '2027-01-20', maxStudents: 100, availableSeats: 100 }
  ];

  // Đợt ĐK nguyện vọng học lại (ID_phan_loai = 5) đúng hệ ĐHCQ
  const upcomingWishTerms = [
    { kyDangKy: 180, heId: 4, phanLoaiId: 5, hocKy: 2, namHoc: '2026-2027', tuNgay: '2027-02-01', denNgay: '2027-02-15', termDescription: 'ĐHCQ ĐK nguyện vọng học lại HK2' }
  ];

  const { matches, summary } = matchCoursesForRetakeOrImprovement({
    allGrades,
    upcomingOpenCourses,
    upcomingWishTerms,
    enrolledCourseCodes: new Set(['M02']),
    studentHeId: 4
  });

  // M02 (đã đăng ký) và KT102 (sai hệ ĐTTX) đều bị loại
  assert.equal(matches.some((m) => m.courseCode === 'M02'), false);
  assert.equal(matches.some((m) => m.courseCode === 'KT102'), false);

  // M01 có 1 dòng lớp chính (2 lớp, 75 chỗ) + 1 dòng đợt nguyện vọng
  const m01Main = matches.find((m) => m.courseCode === 'M01' && !m.isWishRound);
  assert.ok(m01Main);
  assert.equal(m01Main.openClassCount, 2);
  assert.equal(m01Main.availableSeats, 75);
  assert.equal(m01Main.classes.length, 2);
  assert.equal(m01Main.weekRange, 'Tuần 23–44');

  const m01Wish = matches.find((m) => m.courseCode === 'M01' && m.isWishRound);
  assert.ok(m01Wish);
  assert.equal(m01Wish.phanLoaiId, 5);

  assert.equal(summary.failedCount, 1);
  assert.equal(summary.improveDCount, 1);
  assert.equal(summary.improveCCount, 0);
});

test('retakeClassAlert: chính sách chống spam Push — luôn đẩy F & CĐR < C; D/D+ chỉ đẩy khi CPA < 2.0; C KHÔNG đẩy Push', () => {
  const sampleMatches = [
    { courseCode: 'M01', courseName: 'Giải tích 1', suggestionType: 'retake_f', category: 'required' },
    { courseCode: 'NN703011', courseName: 'Tiếng Anh 1', suggestionType: 'retake_standard', category: 'required' },
    { courseCode: 'KT101', courseName: 'Kinh tế vi mô', suggestionType: 'improve_d', category: 'improve' },
    { courseCode: 'KT102', courseName: 'Nguyên lý kế toán', suggestionType: 'improve_c', category: 'improve' }
  ];

  // SV CPA tốt (2.8) -> chỉ đẩy Push Nhóm 1 (M01 + NN703011), KHÔNG spam KT101 (D) và KT102 (C)
  const highCpaPush = selectMatchesForRetakePush(sampleMatches, 2.8);
  assert.deepEqual(
    highCpaPush.map((m) => m.courseCode),
    ['M01', 'NN703011']
  );

  // SV CPA yếu (1.75 < 2.0) -> đẩy Push kèm cả KT101 (D), vẫn KHÔNG đẩy KT102 (C)
  const lowCpaPush = selectMatchesForRetakePush(sampleMatches, 1.75);
  assert.deepEqual(
    lowCpaPush.map((m) => m.courseCode),
    ['M01', 'NN703011', 'KT101']
  );
});

test('retakeClassAlert: scanAndNotifyRetakeClasses đẩy Push chống trùng và KHÔNG gửi cho SV CPA tốt chỉ có điểm D/C', async () => {
  const store = new Map();
  const mockDeps = {
    getPool: async () => ({}),
    fetchUpcomingOpenCourses: async () => [
      { kyDangKy: 155, heId: 4, phanLoaiId: 1, hocKy: 2, namHoc: '2026-2027', courseCode: 'M01', courseName: 'Giải tích 1', openClassCount: 3 },
      { kyDangKy: 155, heId: 4, phanLoaiId: 1, hocKy: 2, namHoc: '2026-2027', courseCode: 'KT101', courseName: 'Kinh tế vi mô', openClassCount: 2 }
    ],
    fetchUpcomingWishTerms: async () => [],
    fetchStudentHeId: async () => 4,
    fetchStudentEnrolledCourseCodes: async () => new Set(),
    User: {
      findAll: async () => [
        { id: 'sv-1', username: 'DTC001', role: 'student', tuafStudentId: 'guid-1' },
        { id: 'sv-2', username: 'DTC002', role: 'student', tuafStudentId: 'guid-2' }
      ]
    },
    Grade: {
      findAll: async ({ where }) =>
        where.userId === 'sv-1'
          ? [{ courseCode: 'M01', courseName: 'Giải tích 1', letterGrade: 'F', totalGrade4: 0, credits: 3 }]
          : [
              // SV 2 CPA = 2.75 (chỉ có 1 môn D + 1 môn A) -> KHÔNG đẩy Push
              { courseCode: 'KT101', courseName: 'Kinh tế vi mô', letterGrade: 'D', totalGrade4: 1.0, credits: 3 },
              { courseCode: 'CS100', courseName: 'Tin học', letterGrade: 'A', totalGrade4: 4.0, credits: 3 }
            ]
    },
    DeviceToken: { findAll: async () => [{ token: 'ExponentPushToken[sv_tok]' }] },
    NotificationOutbox: {
      findOrCreate: async ({ where, defaults }) => {
        if (store.has(where.dedupeKey)) return [store.get(where.dedupeKey), false];
        store.set(where.dedupeKey, defaults);
        return [defaults, true];
      }
    }
  };

  const r1 = await scanAndNotifyRetakeClasses({ deps: mockDeps });
  assert.equal(r1.scannedStudents, 2);
  assert.equal(r1.matchedStudents, 1); // Chỉ sv-1 được đẩy Push
  assert.equal(r1.pushesQueued, 1);

  const r2 = await scanAndNotifyRetakeClasses({ deps: mockDeps });
  assert.equal(r2.matchedStudents, 1);
  assert.equal(r2.pushesQueued, 0); // Dedupe chống gửi lặp
});
