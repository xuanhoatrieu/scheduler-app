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
  evaluateDeferDeadlineWindow,
  validateExamOneStopSubmission,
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
    passedCourseCodes,
    now: new Date('2026-12-30T02:00:00Z')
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
    passedCourseCodes: new Set(),
    now: new Date('2026-12-30T02:00:00Z')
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

test('deferredExamService: evaluateMakeupDeadlineWindow tính hạn cứng 14 ngày trước ngày bắt đầu kỳ thi (mọi hệ) và đóng khi < 14 ngày hoặc kỳ thi đã bắt đầu', () => {
  const opp = { examStartDate: '2027-01-25', examEndDate: '2027-02-05', examDate: '2027-02-02' };

  // Còn 35 ngày tới ngày bắt đầu kỳ thi (còn 21 ngày tới hạn 11/01/2027) -> early_notice, mở đăng ký
  const wEarly = evaluateMakeupDeadlineWindow(opp, new Date('2026-12-21T02:00:00Z'));
  assert.equal(wEarly.examPeriodStartDate, '2027-01-25'); // Luôn lấy ngày bắt đầu kỳ thi, KHÔNG lấy examDate 02/02
  assert.equal(wEarly.daysUntilExam, 35);
  assert.equal(wEarly.registrationDeadlineDate, '2027-01-11');
  assert.equal(wEarly.recommendedDeadlineDate, '2027-01-11');
  assert.equal(wEarly.daysUntilDeadline, 21);
  assert.equal(wEarly.isRegistrationOpen, true);
  assert.equal(wEarly.reminderStage, 'early_notice');
  assert.equal(wEarly.urgency, 'info');

  // Còn 12 ngày tới hạn chót (26 ngày tới kỳ thi) -> open_window
  const wOpen = evaluateMakeupDeadlineWindow(opp, new Date('2026-12-30T02:00:00Z'));
  assert.equal(wOpen.daysUntilDeadline, 12);
  assert.equal(wOpen.isRegistrationOpen, true);
  assert.equal(wOpen.reminderStage, 'open_window');
  assert.equal(wOpen.urgency, 'recommended');

  // Còn 5 ngày tới hạn chót (19 ngày tới kỳ thi) -> deadline_soon
  const wSoon = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-06T02:00:00Z'));
  assert.equal(wSoon.daysUntilDeadline, 5);
  assert.equal(wSoon.isRegistrationOpen, true);
  assert.equal(wSoon.reminderStage, 'deadline_soon');
  assert.equal(wSoon.urgency, 'urgent');

  // Đúng ngày hạn chót 11/01/2027 (còn 14 ngày tới kỳ thi, 0 ngày tới hạn) -> final_call, VẪN MỞ đến hết ngày
  const wLastDay = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-11T16:50:00Z')); // 23:50 giờ VN
  assert.equal(wLastDay.daysUntilExam, 14);
  assert.equal(wLastDay.daysUntilDeadline, 0);
  assert.equal(wLastDay.isRegistrationOpen, true);
  assert.equal(wLastDay.reminderStage, 'final_call');
  assert.equal(wLastDay.urgency, 'critical');

  // Quá hạn 1 ngày (12/01/2027, còn 13 ngày tới kỳ thi) -> registration_closed (ĐÓNG!)
  const wClosedBeforeStart = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-12T02:00:00Z'));
  assert.equal(wClosedBeforeStart.daysUntilExam, 13);
  assert.equal(wClosedBeforeStart.daysUntilDeadline, -1);
  assert.equal(wClosedBeforeStart.isRegistrationOpen, false);
  assert.equal(wClosedBeforeStart.reminderStage, 'registration_closed');
  assert.equal(wClosedBeforeStart.urgency, 'closed');
  assert.ok(wClosedBeforeStart.closedReason.includes('11/01/2027'));

  // Kỳ thi đã bắt đầu (26/01/2027) dù môn còn 7 ngày nữa mới thi (02/02/2027) -> registration_closed (KHÔNG fallback Den_ngay!)
  const wOngoing = evaluateMakeupDeadlineWindow(opp, new Date('2027-01-26T02:00:00Z'));
  assert.equal(wOngoing.isRegistrationOpen, false);
  assert.equal(wOngoing.reminderStage, 'registration_closed');
  assert.ok(wOngoing.closedReason.includes('25/01/2027'));

  // Đợt thi đã kết thúc (06/02/2027 > Den_ngay 05/02/2027) -> past_exam
  const wPast = evaluateMakeupDeadlineWindow(opp, new Date('2027-02-06T02:00:00Z'));
  assert.equal(wPast.isRegistrationOpen, false);
  assert.equal(wPast.reminderStage, 'past_exam');
});

test('deferredExamService: nhắc lại đúng mốc trước hạn chót (Push + Email), KHÔNG nhắc sau khi quá hạn và TỰ DỪNG khi SV đã nộp đơn', async () => {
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

  // 1. Đầu kỳ (còn 21 ngày tới hạn 11/01): chỉ gửi Push early_notice, chưa gửi email
  const rEarly = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2026-12-21T02:00:00Z') });
  assert.equal(rEarly.pushesQueued, 1);
  assert.equal(rEarly.emailsSent, 0);

  // 2. Mốc deadline_soon (06/01 — còn 5 ngày tới hạn 11/01): gửi Push + Email nhắc gấp
  const rSoon = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-06T02:00:00Z') });
  assert.equal(rSoon.pushesQueued, 1);
  assert.equal(rSoon.emailsSent, 1);
  assert.equal(sentEmails.length, 1);
  assert.ok(sentEmails[0].to.includes('dtc009@tuaf.edu.vn'));
  assert.ok(sentEmails[0].html.includes('14 ngày'));

  // 3. Chạy lại cùng mốc deadline_soon hôm sau (07/01 — còn 4 ngày tới hạn): không gửi lặp
  const rSoonDup = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-07T02:00:00Z') });
  assert.equal(rSoonDup.pushesQueued, 0);
  assert.equal(rSoonDup.emailsSent, 0);

  // 4. Quá hạn 1 ngày (12/01 — còn 13 ngày tới kỳ thi 25/01): TUYỆT ĐỐI KHÔNG nhắc nữa (opportunitiesFound = 0)
  const rAfterDeadline = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-12T02:00:00Z') });
  assert.equal(rAfterDeadline.opportunitiesFound, 0);
  assert.equal(rAfterDeadline.pushesQueued, 0);
  assert.equal(rAfterDeadline.emailsSent, 0);

  // 5. Trong mốc final_call (10/01 — còn 1 ngày tới hạn) nhưng SV ĐÃ NỘP ĐƠN thi ghép -> tự dừng nhắc hoàn toàn!
  submittedMakeupRequests = [
    { serviceCode: 'DANG_KY_THI_GHEP', status: 'submitted', formData: { selectedExams: [{ courseCode: 'TY703039', courseName: 'Vi sinh vật thú y' }] } }
  ];
  assert.ok(extractSubmittedMakeupCourseCodes(submittedMakeupRequests).has('TY703039'));

  const rFinalAfterSubmit = await scanAndNotifyDeferredExams({ deps: mockDeps, now: new Date('2027-01-10T02:00:00Z') });
  assert.equal(rFinalAfterSubmit.suppressedSubmitted, 1);
  assert.equal(rFinalAfterSubmit.opportunitiesFound, 0);
  assert.equal(rFinalAfterSubmit.pushesQueued, 0);
  assert.equal(rFinalAfterSubmit.emailsSent, 0);

  const emailCheck = buildDeferredExamEmail({
    student: { fullName: 'Nguyễn Thị B', username: 'DTC009' },
    opp: {
      courseCode: 'TY703039',
      courseName: 'Vi sinh vật thú y',
      reminderStage: 'deadline_soon',
      examPeriodStartDate: '2027-01-25',
      estimatedExamDate: '2027-01-25',
      registrationDeadlineDate: '2027-01-11',
      recommendedDeadlineDate: '2027-01-11',
      daysUntilDeadline: 5
    }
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
    // Đúng hệ ĐHCQ (he=4) — còn hạn nộp (bắt đầu 20/01/2027 -> hạn 06/01/2027)
    { idDotThi: 244, heId: 4, moTa: 'ĐHCQ-Thi HK1 Đợt 3', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-20', denNgay: '2027-01-25', ngayThi: '2027-01-22', idMon: 101, courseCode: 'CB702005', courseName: 'Tư tưởng Hồ Chí Minh' },
    // Sai hệ: ĐTTX (he=6), Thạc sĩ (he=3), hệ chung (he=0) — cũng còn hạn nhưng khác hệ
    { idDotThi: 245, heId: 6, moTa: '13.ĐTTX HCM', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-16', denNgay: '2027-01-17', ngayThi: '2027-01-16', idMon: 101, courseCode: 'CB702005', courseName: 'Tư tưởng Hồ Chí Minh' },
    { idDotThi: 252, heId: 3, moTa: 'Thạc sĩ Đợt 1', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-18', denNgay: '2027-01-20', ngayThi: '2027-01-18', idMon: 101, courseCode: 'CB702005', courseName: 'Tư tưởng Hồ Chí Minh' },
    { idDotThi: 240, heId: 0, moTa: 'Đợt thi chung he=0', hocKy: 1, namHoc: '2026-2027', tuNgay: '2027-01-18', denNgay: '2027-01-20', ngayThi: '2027-01-18', idMon: 101, courseCode: 'CB702005', courseName: 'Tư tưởng Hồ Chí Minh' }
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

test('deferredExamService: kỳ thi đã bắt đầu dù môn còn 9 ngày nữa thi vẫn bị ĐÓNG (không báo ở opportunities, hiển thị khóa theo Phương án A ở includeClosed)', () => {
  const now = new Date('2026-12-30T02:00:00Z');
  const deferredRows = [
    // SV hoãn thi trực tiếp ở đợt 244
    { studentCode: 'DTN265304033', idMon: 201, courseCode: 'NN703011', courseName: 'Tiếng Anh 1', deferredDotThiId: 244 },
    // SV hoãn thi ở đợt cũ 228
    { studentCode: 'DTN255785015', idMon: 202, courseCode: 'NN702013', courseName: 'Tiếng Anh 3', deferredDotThiId: 228 }
  ];
  const upcomingBatchCourses = [
    // Đợt 244 ĐÃ BẮT ĐẦU từ 21/12/2026 (21/12 -> 17/01/2027), môn NN702013 có 2 ca thi còn 9 ngày nữa (08/01/2027) và 16 ngày nữa (15/01/2027)
    { idDotThi: 244, heId: 4, moTa: 'ĐHCQ-Thi HK1 Đợt 2', hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-12-21', denNgay: '2027-01-17', idThi: 901, ngayThi: '2027-01-08', idMon: 202, courseCode: 'NN702013', courseName: 'Tiếng Anh 3' },
    { idDotThi: 244, heId: 4, moTa: 'ĐHCQ-Thi HK1 Đợt 2', hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-12-21', denNgay: '2027-01-17', idThi: 902, ngayThi: '2027-01-15', idMon: 202, courseCode: 'NN702013', courseName: 'Tiếng Anh 3' },
    { idDotThi: 244, heId: 4, moTa: 'ĐHCQ-Thi HK1 Đợt 2', hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-12-21', denNgay: '2027-01-17', idThi: 903, ngayThi: '2027-01-08', idMon: 201, courseCode: 'NN703011', courseName: 'Tiếng Anh 1' },
    // Đợt đã kết thúc hẳn (2026-12-25 < 2026-12-30) -> past_exam, bị loại ở mọi chế độ
    { idDotThi: 243, heId: 4, moTa: 'Đợt thi cũ', hocKy: 1, namHoc: '2026-2027', tuNgay: '2026-12-10', denNgay: '2026-12-25', idThi: 800, ngayThi: '2026-12-25', idMon: 202, courseCode: 'NN702013', courseName: 'Tiếng Anh 3' }
  ];
  const activeTermCourses = [
    // HK2 dự phòng cho cả 2 môn
    { kyDangKy: 155, heId: 4, hocKy: 2, namHoc: '2026-2027', tuNgay: '2027-01-18', denNgay: '2027-06-30', classEndDate: '2027-06-10', idMon: 201, courseCode: 'NN703011', courseName: 'Tiếng Anh 1', openClassCount: 3 },
    { kyDangKy: 155, heId: 4, hocKy: 2, namHoc: '2026-2027', tuNgay: '2027-01-18', denNgay: '2027-06-30', classEndDate: '2027-06-10', idMon: 202, courseCode: 'NN702013', courseName: 'Tiếng Anh 3', openClassCount: 2 }
  ];

  // 1. Mặc định (includeClosed = false — dùng cho Banner & Cron Push/Email):
  // Đợt 244 đã bắt đầu từ 21/12/2026 (hạn 07/12/2026) -> BỊ LOẠI hoàn toàn dù môn còn 9 ngày nữa thi!
  // Cả 2 môn chỉ nhận cơ hội mở ở HK2 (ky=155).
  const openOpps = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses,
    activeTermCourses,
    studentHeId: 4,
    now
  });
  assert.equal(openOpps.length, 2);
  assert.ok(openOpps.every((o) => o.isRegistrationOpen === true && o.kyDangKy === 155));

  // 2. Chế độ Phương án A (includeClosed = true — dùng cho Modal Chọn Đợt):
  // NN702013 vẫn hiển thị đúng 1 dòng khóa (dedupe 2 ca thi 901/902) của Đợt 244 với isRegistrationOpen = false + HK2 mở
  const modalOpps = matchDeferredExamsWithUpcomingBatches({
    deferredRows,
    upcomingBatchCourses,
    activeTermCourses,
    studentHeId: 4,
    includeClosed: true,
    now
  });
  const nn3 = modalOpps.filter((o) => o.courseCode === 'NN702013');
  assert.equal(nn3.length, 2);
  const closedDot244 = nn3.find((o) => o.idDotThi === 244);
  const openHk2 = nn3.find((o) => o.kyDangKy === 155);
  assert.ok(closedDot244);
  assert.equal(closedDot244.isRegistrationOpen, false);
  assert.equal(closedDot244.reminderStage, 'registration_closed');
  assert.equal(closedDot244.examPeriodStartDate, '2026-12-21');
  assert.equal(closedDot244.registrationDeadlineDate, '2026-12-07');
  assert.ok(openHk2 && openHk2.isRegistrationOpen === true);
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

test('deferredExamService: evaluateDeferDeadlineWindow tính hạn Xin hoãn thi đến HẾT NGÀY DIỄN RA THI (giờ VN)', () => {
  // Ngày thi 30/12/2026 -> 23:50 giờ VN ngày 30/12 (16:50 UTC) vẫn HỢP LỆ (last_day)
  const onExamDayLate = evaluateDeferDeadlineWindow(
    { examDate: '2026-12-30' },
    new Date('2026-12-30T16:50:00Z')
  );
  assert.equal(onExamDayLate.isDeferOpen, true);
  assert.equal(onExamDayLate.deferStatus, 'last_day');
  assert.equal(onExamDayLate.daysUntilExam, 0);

  // Sang 00:05 giờ VN ngày 31/12/2026 (17:05 UTC ngày 30/12) -> HẾT HẠN
  const afterExamDay = evaluateDeferDeadlineWindow(
    { examDate: '30/12/2026' },
    new Date('2026-12-30T17:05:00Z')
  );
  assert.equal(afterExamDay.isDeferOpen, false);
  assert.equal(afterExamDay.deferStatus, 'closed');
  assert.equal(afterExamDay.daysUntilExam, -1);
  assert.ok(afterExamDay.deferClosedReason.includes('30/12/2026'));

  // Môn thi tương lai 05/01/2027 (hôm nay 30/12/2026) -> CÒN HẠN (6 ngày)
  const futureExam = evaluateDeferDeadlineWindow(
    { examDate: '2027-01-05' },
    new Date('2026-12-30T02:00:00Z')
  );
  assert.equal(futureExam.isDeferOpen, true);
  assert.equal(futureExam.deferStatus, 'open');
  assert.equal(futureExam.daysUntilExam, 6);
});

test('deferredExamService: validateExamOneStopSubmission chặn cứng cả DANG_KY_THI_GHEP quá hạn 14 ngày (mọi hệ) lẫn DON_HOAN_THI quá ngày thi', async () => {
  const now = new Date('2026-12-30T02:00:00Z'); // 09:00 VN 30/12/2026
  const deps = {
    fetchBatchMapByIds: async () => ({
      244: { startDate: '2026-12-21', endDate: '2027-01-17', examBatchName: 'ĐHCQ-Thi HK1 Đợt 2' },
      245: { startDate: '2027-01-09', endDate: '2027-01-10', examBatchName: '11.ĐTTX HN' },
      247: { startDate: '2027-01-16', endDate: '2027-01-17', examBatchName: '13.ĐTTX HCM' },
      252: { startDate: '2026-08-17', endDate: '2027-01-30', examBatchName: 'SĐH-Thi HK1 K34' }
    }),
    fetchPlannedBatchMapByIds: async () => ({
      plan_155_w1: { startDate: '2027-04-05', endDate: '2027-04-18', examBatchName: 'Dự kiến HK2 Đợt 1' }
    }),
    fetchExamDateMapByThiIds: async () => ({
      501: '2026-12-29', // Đã qua hôm qua
      502: '2026-12-30', // Đúng hôm nay -> hợp lệ đến hết ngày
      503: '2027-01-04'  // Tương lai -> hợp lệ
    })
  };

  // 1. Thi ghép ĐHCQ đợt 244 (bắt đầu 21/12) dù client gửi examDate 08/01/2027 (còn 9 ngày) -> PHẢI BỊ CHẶN!
  const rejOngoing = await validateExamOneStopSubmission({
    serviceCode: 'DANG_KY_THI_GHEP',
    selectedExams: [{ idDotThi: 244, courseCode: 'NN702013', courseName: 'Tiếng Anh 3', examDate: '2027-01-08' }],
    deps,
    now
  });
  assert.equal(rejOngoing.valid, false);
  assert.equal(rejOngoing.code, 'MAKEUP_DEADLINE_PASSED');
  assert.ok(rejOngoing.message.includes('07/12/2026'));

  // 2. Thi ghép ĐTTX đợt 245 (bắt đầu 09/01/2027 — còn 10 ngày < 14 ngày) -> PHẢI BỊ CHẶN!
  const rejLess14 = await validateExamOneStopSubmission({
    serviceCode: 'DANG_KY_THI_GHEP',
    selectedExams: [{ idDotThi: 245, courseCode: 'CB702005', courseName: 'Tư tưởng HCM' }],
    deps,
    now
  });
  assert.equal(rejLess14.valid, false);
  assert.equal(rejLess14.code, 'MAKEUP_DEADLINE_PASSED');
  assert.ok(rejLess14.message.includes('26/12/2026'));

  // 3. Thi ghép SĐH đợt 252 (bắt đầu 17/08/2026 — áp dụng thống nhất mọi hệ) -> PHẢI BỊ CHẶN!
  const rejSdh = await validateExamOneStopSubmission({
    serviceCode: 'DANG_KY_THI_GHEP',
    selectedExams: [{ idDotThi: 252, courseCode: 'SDH01', courseName: 'Triết học SĐH', examDate: '2027-01-25' }],
    deps,
    now
  });
  assert.equal(rejSdh.valid, false);
  assert.equal(rejSdh.code, 'MAKEUP_DEADLINE_PASSED');

  // 4. Thi ghép ĐTTX đợt 247 (bắt đầu 16/01/2027 -> hạn 02/01/2027, còn 3 ngày) & HK2 plan_155_w1 -> HỢP LỆ!
  const okMakeup = await validateExamOneStopSubmission({
    serviceCode: 'DANG_KY_THI_GHEP',
    selectedExams: [
      { idDotThi: 247, courseCode: 'CB702005', courseName: 'Tư tưởng HCM' },
      { idDotThi: 'plan_155_w1', courseCode: 'KM703045', courseName: 'ĐGTĐMT' }
    ],
    deps,
    now
  });
  assert.equal(okMakeup.valid, true);

  // 5. Xin hoãn thi môn thi hôm qua (idThi=501, 29/12/2026) -> PHẢI BỊ CHẶN!
  const rejDeferPast = await validateExamOneStopSubmission({
    serviceCode: 'DON_HOAN_THI',
    selectedExams: [{ idThi: 501, courseCode: 'NN703011', courseName: 'Tiếng Anh 1', examDate: '2027-01-10' }],
    deps,
    now
  });
  assert.equal(rejDeferPast.valid, false);
  assert.equal(rejDeferPast.code, 'DEFER_DEADLINE_PASSED');
  assert.ok(rejDeferPast.message.includes('29/12/2026'));

  // 6. Xin hoãn thi nhập tay ngày đã qua (28/12/2026) -> PHẢI BỊ CHẶN!
  const rejDeferManual = await validateExamOneStopSubmission({
    serviceCode: 'DON_HOAN_THI',
    selectedExams: [{ idThi: null, courseCode: 'CS101', courseName: 'Tin học', examDate: '28/12/2026' }],
    deps,
    now
  });
  assert.equal(rejDeferManual.valid, false);
  assert.equal(rejDeferManual.code, 'DEFER_DEADLINE_PASSED');

  // 7. Xin hoãn thi môn thi đúng hôm nay (502: 30/12/2026) & tương lai (503: 04/01/2027) -> HỢP LỆ!
  const okDefer = await validateExamOneStopSubmission({
    serviceCode: 'DON_HOAN_THI',
    selectedExams: [
      { idThi: 502, courseCode: 'NN703011', courseName: 'Tiếng Anh 1' },
      { idThi: 503, courseCode: 'KN703051', courseName: 'Marketing' }
    ],
    deps,
    now
  });
  assert.equal(okDefer.valid, true);
});
