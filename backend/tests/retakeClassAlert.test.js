process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  matchFailedCoursesWithUpcomingClasses,
  buildRetakeCoursePush,
  scanAndNotifyRetakeClasses
} = require('../services/retakeClassAlertService');

test('retakeClassAlert: chỉ báo các môn điểm F CHƯA học lại đạt trùng lớp dự kiến mở kỳ tới', () => {
  const allGrades = [
    // Môn M01 bị F và CHƯA qua -> PHẢI báo
    { courseCode: 'M01', courseName: 'Giải tích 1', credits: 3, letterGrade: 'F' },
    // Môn M02 từng bị F nhưng đã học lại đạt C -> TUYỆT ĐỐI KHÔNG báo
    { courseCode: 'M02', courseName: 'Hóa đại cương', credits: 3, letterGrade: 'F' },
    { courseCode: 'M02', courseName: 'Hóa đại cương', credits: 3, letterGrade: 'C' },
    // Môn M03 bị F nhưng kỳ tới không mở lớp -> không báo
    { courseCode: 'M03', courseName: 'Chuyên đề đặc biệt', credits: 2, letterGrade: 'F' }
  ];

  const upcomingOpenCourses = [
    { kyDangKy: 172, hocKy: 2, namHoc: '2026-2027', courseCode: 'M01', courseName: 'Giải tích 1', openClassCount: 4 },
    { kyDangKy: 172, hocKy: 2, namHoc: '2026-2027', courseCode: 'M02', courseName: 'Hóa đại cương', openClassCount: 2 }
  ];

  const matches = matchFailedCoursesWithUpcomingClasses({ allGrades, upcomingOpenCourses });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].courseCode, 'M01');
  assert.equal(matches[0].openClassCount, 4);

  const push = buildRetakeCoursePush(matches);
  assert.ok(push.title.includes('HK2 2026-2027'));
  assert.ok(push.body.includes('Giải tích 1 (4 lớp)'));
});

test('retakeClassAlert: scanAndNotifyRetakeClasses đẩy Push chống gửi trùng trong cùng đợt ĐKHP', async () => {
  const store = new Map();
  const mockDeps = {
    getPool: async () => ({}),
    fetchUpcomingOpenCourses: async () => [
      { kyDangKy: 172, hocKy: 2, namHoc: '2026-2027', courseCode: 'M01', courseName: 'Giải tích 1', openClassCount: 3 }
    ],
    User: { findAll: async () => [{ id: 'sv-1', username: 'DTC001', role: 'student' }] },
    Grade: { findAll: async () => [{ courseCode: 'M01', courseName: 'Giải tích 1', letterGrade: 'F', credits: 3 }] },
    DeviceToken: { findAll: async () => [{ token: 'ExponentPushToken[sv1_tok]' }] },
    NotificationOutbox: {
      findOrCreate: async ({ where, defaults }) => {
        if (store.has(where.dedupeKey)) return [store.get(where.dedupeKey), false];
        store.set(where.dedupeKey, defaults);
        return [defaults, true];
      }
    }
  };

  const r1 = await scanAndNotifyRetakeClasses({ deps: mockDeps });
  assert.equal(r1.matchedStudents, 1);
  assert.equal(r1.pushesQueued, 1);

  const r2 = await scanAndNotifyRetakeClasses({ deps: mockDeps });
  assert.equal(r2.matchedStudents, 1);
  assert.equal(r2.pushesQueued, 0);
});
