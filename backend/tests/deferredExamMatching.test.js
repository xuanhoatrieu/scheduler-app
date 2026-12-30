process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  matchesStudentHe,
  groupPlannedExamWaves,
  expandActiveTermCoursesByExamWaves,
  buildPlannedUpcomingBatches,
  buildExamBatchDisplayName,
  evaluateMakeupDeadlineWindow,
  extractSubmittedMakeupCourseCodes,
  matchDeferredExamsWithUpcomingBatches,
  buildDeferredExamPush,
  buildDeferredExamEmail,
  scanAndNotifyDeferredExams
} = require('../services/deferredExamService');
const { renderSignedApplicationFormHtml } = require('../services/oneStopPdfService');
const { renderSelectedExamsEmailHtml } = require('../services/oneStopNotificationService');

test('deferredExamService: buildExamBatchDisplayName ưu tiên Mo_ta dễ hiểu hơn số Ten_dot', () => {
  assert.equal(
    buildExamBatchDisplayName({ tenDot: '2', moTa: 'ĐHCQ-Thi Học Kì 1 Đợt 2 Năm Học 2026 - 2027', hocKy: 1, namHoc: '2026-2027' }),
    'ĐHCQ-Thi Học Kì 1 Đợt 2 Năm Học 2026 - 2027'
  );
  assert.equal(
    buildExamBatchDisplayName({ tenDot: '2', moTa: '', hocKy: 1, namHoc: '2026-2027' }),
    'Đợt 2 — HK1 (2026-2027)'
  );
});

test('OneStop PDF & Email: hiển thị đầy đủ hồ sơ SV + bảng nhiều môn thi (Hoãn thi / Thi ghép)', () => {
  const req = {
    requestCode: 'MC-2026-0123',
    serviceName: 'Đơn xin hoãn thi kết thúc học phần',
    assignedDepartment: 'DAO_TAO',
    studentFullName: 'Nguyễn Văn A',
    studentUsername: 'DTN23531700004',
    studentClass: 'CNTT 55',
    studentFaculty: 'Khoa Công nghệ thông tin',
    studentPhone: '0988123456',
    studentEmail: 'dtn23531700004@tuaf.edu.vn',
    approvalFlow: ['student', 'gvcn', 'faculty'],
    formData: {
      reason: 'Nằm viện điều trị',
      studentProfile: {
        dob: '15/08/2005',
        idCard: '019205001234',
        cohort: 55,
        educationSystem: 'Đại học chính quy',
        majorName: 'Công nghệ thông tin',
        schoolEmail: 'dtn23531700004@tuaf.edu.vn'
      },
      selectedExams: [
        { courseCode: 'NN703011', courseName: 'Tiếng Anh 1', examBatchName: 'ĐHCQ-Thi HK1 Đợt 2', examDate: '2026-12-30', examPeriod: 'Tiết 1-2', examRoom: 'P201', sbd: '015' },
        { courseCode: 'KN703051', courseName: 'Marketing', examBatchName: 'ĐHCQ-Thi HK1 Đợt 2', examDate: '2026-12-31', examPeriod: 'Tiết 4-5', examRoom: 'P305', sbd: '022' }
      ]
    }
  };
  const html = renderSignedApplicationFormHtml({ request: req, service: { department: 'DAO_TAO' } });
  assert.ok(html.includes('15/08/2005'));
  assert.ok(html.includes('019205001234'));
  assert.ok(html.includes('dtn23531700004@tuaf.edu.vn'));
  assert.ok(html.includes('Tiếng Anh 1'));
  assert.ok(html.includes('Marketing'));
  assert.ok(html.includes('Ban Chủ nhiệm Khoa'));
  assert.ok(html.includes('Giáo viên Chủ nhiệm'));

  const emailHtml = renderSelectedExamsEmailHtml(req);
  assert.ok(emailHtml.includes('(2 môn)'));
  assert.ok(emailHtml.includes('NN703011'));
  assert.ok(emailHtml.includes('KN703051'));
});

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
    fetchActiveTermCourses: async () => [],
    fetchStudentDeferredExams: async () => [
      { studentCode: 'DTC001', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', deferredReason: 'Nằm viện' }
    ],
    User: { findAll: async () => [{ id: 'stu-1', username: 'DTC001', tuafStudentId: 'sv-id-1', email: 'dtc001@tuaf.edu.vn' }] },
    Grade: { findAll: async () => [] },
    ServiceRequest: { findAll: async () => [] },
    DeviceToken: { findAll: async () => [{ token: 'ExponentPushToken[stu1token]' }] },
    sendEmail: async () => true,
    NotificationOutbox: {
      findOrCreate: async ({ where, defaults }) => {
        if (outboxStore.has(where.dedupeKey)) return [outboxStore.get(where.dedupeKey), false];
        outboxStore.set(where.dedupeKey, defaults);
        return [defaults, true];
      }
    }
  };

  const run1 = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2026-12-20T01:00:00Z') });
  assert.equal(run1.opportunitiesFound, 1);
  assert.equal(run1.pushesQueued, 1);

  // Chạy lần 2 cùng đợt thi & cùng mốc thời gian -> dedupeKey trùng -> không gửi lặp
  const run2 = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2026-12-20T05:00:00Z') });
  assert.equal(run2.opportunitiesFound, 1);
  assert.equal(run2.pushesQueued, 0);
});

test('deferredExamService: báo thi ghép ngay khi môn đang tổ chức trong kỳ dù Phòng Đào tạo CHƯA tạo đợt thi', () => {
  const deferredRows = [
    { studentCode: 'DTC002', idMon: 7777, courseCode: 'CS101', courseName: 'Tin học đại cương', deferredReason: 'Ốm' }
  ];
  const activeTermCourses = [
    { kyDangKy: 159, hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-08-15', denNgay: '2027-01-31', idMon: 7777, courseCode: 'CS101', courseName: 'Tin học đại cương', openClassCount: 4, sampleClassName: 'Tin học đại cương 01' }
  ];

  // upcomingBatchCourses = [] (chưa tạo đợt thi TCT_DotThi)
  const opps = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses: [],
    activeTermCourses,
    passedCourseCodes: new Set()
  });

  assert.equal(opps.length, 1);
  assert.equal(opps[0].matchSource, 'active_term');
  assert.equal(opps[0].idDotThi, null);
  assert.equal(opps[0].openClassCount, 4);
  assert.ok(opps[0].examBatchName.includes('HK1 (2026-2027)'));

  const push = buildDeferredExamPush(opps[0]);
  assert.equal(push.data.matchSource, 'active_term');
  assert.ok(push.body.includes('4 lớp HP'));
});

test('deferredExamService: evaluateMakeupDeadlineWindow tính chuẩn 4 mốc nhắc trước kỳ thi (đầu kỳ, 3 tuần, 2 tuần, nhắc chót)', () => {
  const opp = { examStartDate: '2027-01-25' };

  // Còn 35 ngày (> 3 tuần) -> early_notice
  const wEarly = evaluateMakeupDeadlineWindow(opp, new Date('2026-12-21T02:00:00Z'));
  assert.equal(wEarly.daysUntilExam, 35);
  assert.equal(wEarly.recommendedDeadlineDate, '2027-01-11');
  assert.equal(wEarly.reminderStage, 'early_notice');
  assert.equal(wEarly.urgency, 'info');

  // Còn 19 ngày (khung 3 tuần: 15-21 ngày) -> window_3w
  const w3w = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-06T02:00:00Z'));
  assert.equal(w3w.daysUntilExam, 19);
  assert.equal(w3w.reminderStage, 'window_3w');
  assert.equal(w3w.urgency, 'recommended');

  // Còn 13 ngày (khung 2 tuần: 11-14 ngày) -> window_2w
  const w2w = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-12T02:00:00Z'));
  assert.equal(w2w.daysUntilExam, 13);
  assert.equal(w2w.reminderStage, 'window_2w');
  assert.equal(w2w.urgency, 'urgent');

  // Còn 7 ngày (<= 10 ngày) -> final_call
  const wFinal = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-18T02:00:00Z'));
  assert.equal(wFinal.daysUntilExam, 7);
  assert.equal(wFinal.reminderStage, 'final_call');
  assert.equal(wFinal.urgency, 'critical');

  // Đã qua ngày thi -> past_exam
  const wPast = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-27T02:00:00Z'));
  assert.equal(wPast.reminderStage, 'past_exam');
});

test('deferredExamService: nhắc lại đúng mốc 3 tuần & 2 tuần (Push + Email) và TỰ DỪNG khi SV đã nộp đơn thi ghép', async () => {
  const outboxStore = new Map();
  const sentEmails = [];
  let submittedMakeupRequests = [];

  const mockDeps = {
    getPool: async () => ({}),
    fetchUpcomingExamBatchCourses: async () => [
      { idDotThi: 300, tenDot: 'Đợt 1', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-25', denNgay: '2027-01-30', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' }
    ],
    fetchActiveTermCourses: async () => [],
    fetchStudentDeferredExams: async () => [
      { studentCode: 'DTC009', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', deferredReason: 'Ốm' }
    ],
    User: { findAll: async () => [{ id: 'stu-9', username: 'DTC009', fullName: 'Nguyễn Thị B', tuafStudentId: 'sv-9', email: 'dtc009@tuaf.edu.vn' }] },
    Grade: { findAll: async () => [] },
    ServiceRequest: {
      findAll: async ({ where }) => (where.serviceCode === 'DANG_KY_THI_GHEP' ? submittedMakeupRequests : [])
    },
    DeviceToken: { findAll: async () => [{ token: 'ExponentPushToken[stu9]' }] },
    sendEmail: async (payload) => {
      sentEmails.push(payload);
      return true;
    },
    NotificationOutbox: {
      findOrCreate: async ({ where, defaults }) => {
        if (outboxStore.has(where.dedupeKey)) return [outboxStore.get(where.dedupeKey), false];
        outboxStore.set(where.dedupeKey, defaults);
        return [defaults, true];
      }
    }
  };

  // 1. Đầu kỳ (còn 35 ngày): chỉ gửi Push early_notice, chưa gửi email
  const rEarly = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2026-12-21T02:00:00Z') });
  assert.equal(rEarly.pushesQueued, 1);
  assert.equal(rEarly.emailsSent, 0);

  // 2. Bước vào mốc 3 tuần trước kỳ thi (còn 19 ngày): gửi Push + Email nhắc sớm
  const r3w = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-06T02:00:00Z') });
  assert.equal(r3w.pushesQueued, 1);
  assert.equal(r3w.emailsSent, 1);
  assert.equal(sentEmails.length, 1);
  assert.ok(sentEmails[0].to.includes('dtc009@tuaf.edu.vn'));
  assert.ok(sentEmails[0].html.includes('2 đến 3 tuần'));

  // 3. Chạy lại cùng mốc 3 tuần hôm sau (còn 18 ngày): không gửi lặp
  const r3wDup = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-07T02:00:00Z') });
  assert.equal(r3wDup.pushesQueued, 0);
  assert.equal(r3wDup.emailsSent, 0);

  // 4. Bước vào mốc 2 tuần (còn 13 ngày) nhưng SV ĐÃ NỘP ĐƠN thi ghép -> tự dừng nhắc hoàn toàn!
  submittedMakeupRequests = [
    { serviceCode: 'DANG_KY_THI_GHEP', status: 'submitted', formData: { selectedExams: [{ courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' }] } }
  ];
  assert.ok(extractSubmittedMakeupCourseCodes(submittedMakeupRequests).has('TY703039'));

  const r2wAfterSubmit = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-12T02:00:00Z') });
  assert.equal(r2wAfterSubmit.suppressedSubmitted, 1);
  assert.equal(r2wAfterSubmit.opportunitiesFound, 0);
  assert.equal(r2wAfterSubmit.pushesQueued, 0);
  assert.equal(r2wAfterSubmit.emailsSent, 0);

  const emailCheck = buildDeferredExamEmail({
    student: { fullName: 'Nguyễn Thị B', username: 'DTC009' },
    opp: { courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', reminderStage: 'window_2w', estimatedExamDate: '2027-01-25', recommendedDeadlineDate: '2027-01-11' }
  });
  assert.ok(emailCheck.subject.includes('Vi sinh vật thú y'));
  assert.ok(emailCheck.html.includes('11/01/2027'));
});

test('deferredExamService: matchesStudentHe lọc cứng theo đúng hệ đào tạo (của hệ nào load ra của hệ đó)', () => {
  assert.equal(matchesStudentHe(4, 4), true);
  assert.equal(matchesStudentHe(6, 6), true);
  // Khác hệ hoặc không rõ hệ (0 / null) đều bị loại khi biết hệ của SV
  assert.equal(matchesStudentHe(6, 4), false);
  assert.equal(matchesStudentHe(3, 4), false);
  assert.equal(matchesStudentHe(14, 4), false);
  assert.equal(matchesStudentHe(0, 4), false);
  assert.equal(matchesStudentHe(null, 4), false);
  assert.equal(matchesStudentHe(4, 6), false);
});

test('deferredExamService: cô lập tuyệt đối theo ID_he — SV ĐHCQ (he=4) không thấy đợt/lớp ĐTTX (he=6), Thạc sĩ (he=3) hay he=0', () => {
  const now = new Date('2026-12-30T02:00:00Z');
  const deferredRows = [
    { studentCode: 'DTN245785017', idMon: 101, courseCode: 'CB702005', courseName: 'Tư tưởng Hồ Chí Minh', deferredDotThiId: 228 },
    { studentCode: 'DTN245785017', idMon: 102, courseCode: 'KM703045', courseName: 'Đánh giá tác động môi trường', deferredDotThiId: 228 }
  ];
  const upcomingBatchCourses = [
    // Đúng hệ ĐHCQ (he=4)
    { idDotThi: 244, heId: 4, moTa: 'ĐHCQ-Thi HK1 Đợt 2', hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-12-21', denNgay: '2027-01-17', ngayThi: '2027-01-04', idMon: 101, courseCode: 'CB702005', courseName: 'Tư tưởng Hồ Chí Minh' },
    // Sai hệ: ĐTTX (he=6), Thạc sĩ (he=3), hệ chung (he=0)
    { idDotThi: 245, heId: 6, moTa: '11.ĐTTX HN', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-09', denNgay: '2027-01-10', ngayThi: '2027-01-09', idMon: 101, courseCode: 'CB702005', courseName: 'Tư tưởng Hồ Chí Minh' },
    { idDotThi: 252, heId: 3, moTa: 'Thạc sĩ Đợt 1', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-15', denNgay: '2027-01-16', ngayThi: '2027-01-15', idMon: 101, courseCode: 'CB702005', courseName: 'Tư tưởng Hồ Chí Minh' },
    { idDotThi: 240, heId: 0, moTa: 'Đợt thi chung he=0', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-12', denNgay: '2027-01-14', ngayThi: '2027-01-12', idMon: 101, courseCode: 'CB702005', courseName: 'Tư tưởng Hồ Chí Minh' }
  ];
  const activeTermCourses = [
    // Đúng hệ ĐHCQ (he=4)
    { kyDangKy: 155, heId: 4, hocKy: 2, namHoc: '2026-2027', tuNgay: '2027-01-18', denNgay: '2027-06-30', classEndDate: '2027-06-20', idMon: 102, courseCode: 'KM703045', courseName: 'Đánh giá tác động môi trường', openClassCount: 2 },
    // Sai hệ: ĐTTX (he=6) và he=0
    { kyDangKy: 166, heId: 6, hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-08-01', denNgay: '2027-06-30', classEndDate: '2027-05-10', idMon: 102, courseCode: 'KM703045', courseName: 'Đánh giá tác động môi trường', openClassCount: 5 },
    { kyDangKy: 159, heId: 0, hocKy: 2, namHoc: '2026-2027', tuNgay: '2027-01-18', denNgay: '2027-06-30', classEndDate: '2027-06-15', idMon: 102, courseCode: 'KM703045', courseName: 'Đánh giá tác động môi trường', openClassCount: 1 }
  ];

  // SV ĐHCQ (studentHeId = 4): chỉ thấy dot=244 và ky=155 (đều heId=4)
  const oppsDhcq = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses,
    activeTermCourses,
    studentHeId: 4,
    now
  });
  assert.equal(oppsDhcq.length, 2);
  assert.ok(oppsDhcq.every((o) => o.heId === 4));
  assert.deepEqual(
    oppsDhcq.map((o) => ({ code: o.courseCode, dot: o.idDotThi, ky: o.kyDangKy })),
    [
      { code: 'CB702005', dot: 244, ky: null },
      { code: 'KM703045', dot: null, ky: 155 }
    ]
  );

  // SV ĐTTX (studentHeId = 6): chỉ thấy dot=245 và ky=166 (đều heId=6), tuyệt đối không thấy ĐHCQ
  const oppsDttx = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses,
    activeTermCourses,
    studentHeId: 6,
    now
  });
  assert.equal(oppsDttx.length, 2);
  assert.ok(oppsDttx.every((o) => o.heId === 6));
  assert.deepEqual(
    oppsDttx.map((o) => ({ code: o.courseCode, dot: o.idDotThi, ky: o.kyDangKy })),
    [
      { code: 'CB702005', dot: 245, ky: null },
      { code: 'KM703045', dot: null, ky: 166 }
    ]
  );
});

test('deferredExamService: loại bỏ chính đợt vừa hoãn (deferredDotThiId), loại mốc past_exam, và xử lý đợt đang diễn ra', () => {
  const now = new Date('2026-12-30T02:00:00Z');
  const deferredRows = [
    // SV hoãn thi trực tiếp ở đợt 244
    { studentCode: 'DTN265304033', idMon: 201, courseCode: 'NN703011', courseName: 'Tiếng Anh 1', deferredDotThiId: 244 },
    // SV hoãn thi ở đợt cũ 228
    { studentCode: 'DTN255785015', idMon: 202, courseCode: 'NN702013', courseName: 'Tiếng Anh 3', deferredDotThiId: 228 }
  ];
  const upcomingBatchCourses = [
    // Đợt 244 đang diễn ra (2026-12-21 -> 2027-01-17), chưa có ngày thi cụ thể cho môn -> lấy denNgay (2027-01-17)
    { idDotThi: 244, heId: 4, moTa: 'ĐHCQ-Thi HK1 Đợt 2', hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-12-21', denNgay: '2027-01-17', ngayThi: null, idMon: 201, courseCode: 'NN703011', courseName: 'Tiếng Anh 1' },
    { idDotThi: 244, heId: 4, moTa: 'ĐHCQ-Thi HK1 Đợt 2', hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-12-21', denNgay: '2027-01-17', ngayThi: null, idMon: 202, courseCode: 'NN702013', courseName: 'Tiếng Anh 3' },
    // Ca thi đã qua ngày (2026-12-25 < 2026-12-30) -> phải bị loại (past_exam)
    { idDotThi: 243, heId: 4, moTa: 'Đợt thi cũ', hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-12-20', denNgay: '2026-12-31', ngayThi: '2026-12-25', idMon: 202, courseCode: 'NN702013', courseName: 'Tiếng Anh 3' }
  ];
  const activeTermCourses = [
    // HK2 dự phòng cho NN703011 (vì đợt 244 bị loại do trùng deferredDotThiId)
    { kyDangKy: 155, heId: 4, hocKy: 2, namHoc: '2026-2027', tuNgay: '2027-01-18', denNgay: '2027-06-30', classEndDate: '2027-06-10', idMon: 201, courseCode: 'NN703011', courseName: 'Tiếng Anh 1', openClassCount: 3 }
  ];

  const opps = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses,
    activeTermCourses,
    studentHeId: 4,
    now
  });

  // NN703011 không bị gợi ý lại đợt 244 mà chuyển sang HK2 active_term (ky=155)
  const nn1 = opps.filter((o) => o.courseCode === 'NN703011');
  assert.equal(nn1.length, 1);
  assert.equal(nn1[0].matchSource, 'active_term');
  assert.equal(nn1[0].idDotThi, null);
  assert.equal(nn1[0].kyDangKy, 155);

  // NN702013 loại đợt 243 (past_exam) và giữ đợt 244 (đang diễn ra, estimatedExamDate = 2027-01-17)
  const nn3 = opps.filter((o) => o.courseCode === 'NN702013');
  assert.equal(nn3.length, 1);
  assert.equal(nn3[0].idDotThi, 244);
  assert.equal(nn3[0].estimatedExamDate, '2027-01-17');
  assert.equal(nn3[0].reminderStage, 'window_3w');
});

test('deferredExamService: scanAndNotifyDeferredExams không gửi Push/Email nhầm đợt ĐTTX (he=6) cho SV ĐHCQ (he=4)', async () => {
  const outboxStore = new Map();
  const mockDeps = {
    getPool: async () => ({}),
    fetchStudentHeId: async () => 4,
    fetchUpcomingExamBatchCourses: async () => [
      // Chỉ có đợt thi của hệ ĐTTX (he=6)
      { idDotThi: 245, heId: 6, moTa: '11.ĐTTX HN', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-09', denNgay: '2027-01-10', ngayThi: '2027-01-09', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' }
    ],
    fetchActiveTermCourses: async () => [],
    fetchStudentDeferredExams: async () => [
      { studentCode: 'DTN245785017', idMon: 4953, courseCode: 'TY703039', courseName: 'Vi sinh vật thú y', deferredDotThiId: 228 }
    ],
    User: { findAll: async () => [{ id: 'stu-dhcq', username: 'DTN245785017', tuafStudentId: 'sv-dhcq', email: 'dtn245785017@tuaf.edu.vn' }] },
    Grade: { findAll: async () => [] },
    ServiceRequest: { findAll: async () => [] },
    DeviceToken: { findAll: async () => [{ token: 'ExponentPushToken[dhcq]' }] },
    sendEmail: async () => true,
    NotificationOutbox: {
      findOrCreate: async ({ where, defaults }) => {
        if (outboxStore.has(where.dedupeKey)) return [outboxStore.get(where.dedupeKey), false];
        outboxStore.set(where.dedupeKey, defaults);
        return [defaults, true];
      }
    }
  };

  const res = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2026-12-30T02:00:00Z') });
  assert.equal(res.scannedStudents, 1);
  assert.equal(res.opportunitiesFound, 0);
  assert.equal(res.pushesQueued, 0);
  assert.equal(res.emailsSent, 0);
});

test('deferredExamService: tự động tách HK2 kế tiếp thành 2 đợt thi dự kiến (Tuần 34-35 & Tuần 45-46) từ tuần OT và không bị trùng khi có TCT_DotThi chính thức', () => {
  const now = new Date('2026-12-30T02:00:00Z');
  const otWeeks = [
    // HK1 Đợt 1 (đã qua) & Đợt 2 (hiện tại)
    { namHoc: '2026-2027', heId: 4, weekNum: 10, startDate: '2026-10-19', endDate: '2026-10-25', lopCount: 88 },
    { namHoc: '2026-2027', heId: 4, weekNum: 11, startDate: '2026-10-26', endDate: '2026-11-01', lopCount: 88 },
    { namHoc: '2026-2027', heId: 4, weekNum: 19, startDate: '2026-12-21', endDate: '2026-12-27', lopCount: 62 },
    { namHoc: '2026-2027', heId: 4, weekNum: 20, startDate: '2026-12-28', endDate: '2027-01-03', lopCount: 62 },
    { namHoc: '2026-2027', heId: 4, weekNum: 21, startDate: '2027-01-04', endDate: '2027-01-10', lopCount: 84 },
    { namHoc: '2026-2027', heId: 4, weekNum: 22, startDate: '2027-01-11', endDate: '2027-01-17', lopCount: 84 },
    // HK2 Đợt 1 (Tuần 34-35) & Đợt 2 (Tuần 45-46)
    { namHoc: '2026-2027', heId: 4, weekNum: 34, startDate: '2027-04-05', endDate: '2027-04-11', lopCount: 115 },
    { namHoc: '2026-2027', heId: 4, weekNum: 35, startDate: '2027-04-12', endDate: '2027-04-18', lopCount: 115 },
    { namHoc: '2026-2027', heId: 4, weekNum: 45, startDate: '2027-06-21', endDate: '2027-06-27', lopCount: 115 },
    { namHoc: '2026-2027', heId: 4, weekNum: 46, startDate: '2027-06-28', endDate: '2027-07-04', lopCount: 115 }
  ];

  const grouped = groupPlannedExamWaves(otWeeks);
  assert.equal(grouped.length, 4);
  assert.equal(grouped[2].startWeek, 34);
  assert.equal(grouped[2].endWeek, 35);
  assert.equal(grouped[3].startWeek, 45);
  assert.equal(grouped[3].endWeek, 46);

  const rawTermRows = [
    // Môn mở ở CẢ 2 đợt HK2 (tuần 32 và tuần 44)
    { kyDangKy: 155, hocKy: 2, namHoc: '2026-2027', heId: 4, termStartWeek: 23, termEndWeek: 46, tuNgay: '2027-01-18', denNgay: '2027-07-04', idMon: 10, courseCode: 'KM703045', courseName: 'Đánh giá tác động môi trường', classEndWeek: 32, openClassCount: 1, classEndDate: '2027-03-28' },
    { kyDangKy: 155, hocKy: 2, namHoc: '2026-2027', heId: 4, termStartWeek: 23, termEndWeek: 46, tuNgay: '2027-01-18', denNgay: '2027-07-04', idMon: 10, courseCode: 'KM703045', courseName: 'Đánh giá tác động môi trường', classEndWeek: 44, openClassCount: 2, classEndDate: '2027-06-20' },
    // Môn chỉ mở ở Đợt 1 HK2 (tuần 32 + 33 -> gom chung 3 lớp vào Đợt 1)
    { kyDangKy: 155, hocKy: 2, namHoc: '2026-2027', heId: 4, termStartWeek: 23, termEndWeek: 46, tuNgay: '2027-01-18', denNgay: '2027-07-04', idMon: 11, courseCode: 'CB702001', courseName: 'Chủ nghĩa xã hội khoa học', classEndWeek: 32, openClassCount: 1, classEndDate: '2027-03-28' },
    { kyDangKy: 155, hocKy: 2, namHoc: '2026-2027', heId: 4, termStartWeek: 23, termEndWeek: 46, tuNgay: '2027-01-18', denNgay: '2027-07-04', idMon: 11, courseCode: 'CB702001', courseName: 'Chủ nghĩa xã hội khoa học', classEndWeek: 33, openClassCount: 2, classEndDate: '2027-04-04' }
  ];

  const expanded = expandActiveTermCoursesByExamWaves(rawTermRows, otWeeks);
  assert.equal(expanded.length, 3);

  const deferredRows = [
    { studentCode: 'DTN245785017', idMon: 10, courseCode: 'KM703045', courseName: 'Đánh giá tác động môi trường', deferredDotThiId: 228 },
    { studentCode: 'DTN245785017', idMon: 11, courseCode: 'CB702001', courseName: 'Chủ nghĩa xã hội khoa học', deferredDotThiId: 228 }
  ];

  // Trường hợp 1: Chưa tạo TCT_DotThi cho HK2 -> hiện đủ cả Đợt 1 (Tuần 34-35) và Đợt 2 (Tuần 45-46)
  const oppsNoOfficialHk2 = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses: [],
    activeTermCourses: expanded,
    studentHeId: 4,
    now
  });

  const kmOpps = oppsNoOfficialHk2.filter((o) => o.courseCode === 'KM703045');
  assert.equal(kmOpps.length, 2);
  assert.equal(kmOpps[0].idDotThi, 'plan_155_w1');
  assert.equal(kmOpps[0].estimatedExamDate, '2027-04-05');
  assert.equal(kmOpps[0].recommendedDeadlineDate, '2027-03-22');
  assert.ok(kmOpps[0].examBatchName.includes('Đợt 1'));
  assert.ok(kmOpps[0].examBatchName.includes('Tuần 34–35'));
  assert.equal(kmOpps[1].idDotThi, 'plan_155_w2');
  assert.equal(kmOpps[1].estimatedExamDate, '2027-06-21');
  assert.equal(kmOpps[1].recommendedDeadlineDate, '2027-06-07');
  assert.ok(kmOpps[1].examBatchName.includes('Đợt 2'));
  assert.ok(kmOpps[1].examBatchName.includes('Tuần 45–46'));

  const cbOpps = oppsNoOfficialHk2.filter((o) => o.courseCode === 'CB702001');
  assert.equal(cbOpps.length, 1);
  assert.equal(cbOpps[0].openClassCount, 3);
  assert.equal(cbOpps[0].idDotThi, 'plan_155_w1');

  // Dropdown upcomingBatches sinh đủ 2 đợt dự kiến HK2
  const plannedBatches = buildPlannedUpcomingBatches(expanded, [], now);
  assert.equal(plannedBatches.length, 2);
  assert.equal(plannedBatches[0].idDotThi, 'plan_155_w1');
  assert.equal(plannedBatches[1].idDotThi, 'plan_155_w2');

  // Trường hợp 2: PĐT đã tạo TCT_DotThi chính thức cho HK2 Đợt 1 (2027-04-05 -> 2027-04-18)
  // -> ưu tiên đợt chính thức cho Đợt 1, nhưng VẪN giữ nguyên bản dự kiến cho Đợt 2 (Tuần 45-46)!
  const officialHk2Dot1 = [
    { idDotThi: 260, heId: 4, moTa: 'ĐHCQ-Thi HK2 Đợt 1 (2026-2027)', hocKy: 2, namHoc: '2026-2027', tuNgay: '2027-04-05', denNgay: '2027-04-18', ngayThi: '2027-04-08', idMon: 10, courseCode: 'KM703045', courseName: 'Đánh giá tác động môi trường' }
  ];
  const oppsWithOfficialDot1 = matchDeferredExamsWithUpcomingBatches({
    deferredRows: [deferredRows[0]],
    upcomingBatchCourses: officialHk2Dot1,
    activeTermCourses: expanded,
    studentHeId: 4,
    now
  });
  assert.equal(oppsWithOfficialDot1.length, 2);
  assert.equal(oppsWithOfficialDot1[0].idDotThi, 260);
  assert.equal(oppsWithOfficialDot1[0].matchSource, 'exam_batch');
  assert.equal(oppsWithOfficialDot1[1].idDotThi, 'plan_155_w2');
  assert.equal(oppsWithOfficialDot1[1].matchSource, 'active_term');

  // Dropdown cũng tự ẩn plan_155_w1 và chỉ bổ sung plan_155_w2
  const plannedAfterOfficialDot1 = buildPlannedUpcomingBatches(
    expanded,
    [{ idDotThi: 260, heId: 4, hocKy: 2, namHoc: '2026-2027', startDate: '2027-04-05', endDate: '2027-04-18' }],
    now
  );
  assert.equal(plannedAfterOfficialDot1.length, 1);
  assert.equal(plannedAfterOfficialDot1[0].idDotThi, 'plan_155_w2');
});
