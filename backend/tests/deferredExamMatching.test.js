process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  matchDeferredExamsWithUpcomingBatches,
  buildDeferredExamPush,
  scanAndNotifyDeferredExams
} = require('../services/deferredExamService');

test('deferredExamService: khớp môn hoãn thi với đợt thi sắp tới và loại bỏ môn đã thi lại đạt', () => {
  const deferredRows = [
    { studentCode: 'DTC001', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', deferredReason: 'Ốm có giấy viện' },
    { studentCode: 'DTC001', idMon: 5001, courseCode: 'TY703040', courseName: 'Giải phẫu động vật', deferredReason: 'Hoãn thi' },
    { studentCode: 'DTC001', idMon: 6000, courseCode: 'TY703099', courseName: 'Môn chưa mở đợt thi', deferredReason: 'Hoãn' }
  ];
  const upcomingBatchCourses = [
    { idDotThi: 251, tenDot: 'Đợt 18', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-23', denNgay: '2027-01-24', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' },
    { idDotThi: 251, tenDot: 'Đợt 18', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-23', denNgay: '2027-01-24', idMon: 5001, courseCode: 'TY703040', courseName: 'Giải phẫu động vật' }
  ];
  // SV đã thi lại đạt môn TY703040 -> chỉ được báo môn TY703039
  const passedCourseCodes = new Set(['TY703040']);

  const opps = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses,
    passedCourseCodes
  });

  assert.equal(opps.length, 1);
  assert.equal(opps[0].courseCode, 'TY703039');
  assert.equal(opps[0].idDotThi, 251);

  const push = buildDeferredExamPush(opps[0]);
  assert.ok(push.title.includes('Vi sinh vật thú y'));
  assert.equal(push.data.type, 'deferred_exam_makeup');
  assert.equal(push.data.serviceCode, 'DANG_KY_THI_GHEP');
});

test('deferredExamService: scanAndNotifyDeferredExams đẩy Push chống trùng khi chạy nhiều lần', async () => {
  const outboxStore = new Map();
  const mockDeps = {
    getPool: async () => ({}),
    fetchUpcomingExamBatchCourses: async () => [
      { idDotThi: 251, tenDot: '18', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-23', denNgay: '2027-01-24', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' }
    ],
    fetchStudentDeferredExams: async () => [
      { studentCode: 'DTC001', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', deferredReason: 'Nằm viện' }
    ],
    User: { findAll: async () => [{ id: 'stu-1', username: 'DTC001', tuafStudentId: 'sv-id-1' }] },
    Grade: { findAll: async () => [] },
    DeviceToken: { findAll: async () => [{ token: 'ExponentPushToken[stu1token]' }] },
    NotificationOutbox: {
      findOrCreate: async ({ where, defaults }) => {
        if (outboxStore.has(where.dedupeKey)) return [outboxStore.get(where.dedupeKey), false];
        outboxStore.set(where.dedupeKey, defaults);
        return [defaults, true];
      }
    }
  };

  const run1 = await scanAndNotifyDeferredExams({ deps: mockDeps });
  assert.equal(run1.opportunitiesFound, 1);
  assert.equal(run1.pushesQueued, 1);

  // Chạy lần 2 cùng đợt thi -> dedupeKey trùng -> không gửi lặp
  const run2 = await scanAndNotifyDeferredExams({ deps: mockDeps });
  assert.equal(run2.opportunitiesFound, 1);
  assert.equal(run2.pushesQueued, 0);
});
