process.env.DB_URI = process.env.DB_URI || 'postgres://test:test@localhost:5432/test_db';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { submitSurveyResponse } = require('../services/surveyService');
const {
  getCampaignAnalytics,
  exportCampaignReportXlsx,
  sendSurveyDeadlineReminders
} = require('../services/surveyAnalyticsService');

test('surveyService: nộp phiếu ẨN DANH 2 LỚP nguyên tử — tách biệt danh tính & mở khóa điểm ngay', async () => {
  const savedParticipations = [];
  const savedResponses = [];
  const now = new Date();

  const mockCampaign = {
    id: 'camp-dh-1',
    templateId: 'tpl-14',
    title: 'Khảo sát học phần HK1 2026-2027 (Đại học)',
    audienceType: 'student',
    educationLevelScope: 'undergraduate',
    scopeType: 'course_evaluation',
    enforcementMode: 'lock_course_grade',
    status: 'active',
    startAt: new Date(now.getTime() - 3600 * 1000),
    endAt: new Date(now.getTime() + 86400 * 1000)
  };
  const mockQuestions = [
    { id: 'q1', questionCode: 'I.1', sectionTitle: 'Nội dung', questionText: 'Phổ biến đề cương', questionType: 'likert_5', isRequired: true, isScored: true },
    { id: 'q2', questionCode: 'I.2', sectionTitle: 'Nội dung', questionText: 'Cách tính điểm rõ ràng', questionType: 'likert_5', isRequired: true, isScored: true }
  ];

  const res = await submitSurveyResponse({
    user: { id: 'user-sv-1', username: 'DTC245601', role: 'student' },
    campaignId: 'camp-dh-1',
    targetKey: 'mon_888',
    targetType: 'course_section',
    targetName: 'Kinh tế nông nghiệp',
    answers: [
      { questionId: 'q1', value: '5', score: 5 },
      { questionId: 'q2', value: '4', score: 4 }
    ],
    openFeedback: 'Thầy giảng dễ hiểu, nhiều ví dụ thực tế.',
    durationSeconds: 42,
    deps: {
      SurveyCampaign: { findByPk: async () => mockCampaign },
      SurveyQuestion: { findAll: async () => mockQuestions },
      SurveyParticipation: {
        findOne: async () => null,
        create: async (row) => {
          savedParticipations.push(row);
          return { id: 'part-1', ...row };
        }
      },
      SurveyResponse: {
        create: async (row) => {
          savedResponses.push(row);
          return { id: 'resp-1', ...row };
        }
      },
      transaction: async (fn) => fn({}),
      resolveProfile: async () => ({
        role: 'student',
        heId: 4,
        educationLevel: 'undergraduate',
        studentClass: 'KTNN 56',
        facultyName: 'Khoa Kinh tế'
      })
    }
  });

  assert.equal(res.unlocked, true);
  assert.equal(res.tuafMonId, '888');
  assert.equal(res.avgScore, 4.5);

  // Lớp 1 (SurveyParticipations) có userId & tuafMonId để mở điểm
  assert.equal(savedParticipations.length, 1);
  assert.equal(savedParticipations[0].userId, 'user-sv-1');
  assert.equal(savedParticipations[0].tuafMonId, '888');

  // Lớp 2 (SurveyResponses) TUYỆT ĐỐI KHÔNG chứa userId / username / studentCode
  assert.equal(savedResponses.length, 1);
  assert.equal('userId' in savedResponses[0], false);
  assert.equal('username' in savedResponses[0], false);
  assert.equal('studentCode' in savedResponses[0], false);
  assert.equal(savedResponses[0].avgScore, 4.5);
});

test('surveyService: CHẶN Học viên Sau đại học nộp vào phiếu hệ Đại học (403) & CHẶN nộp trùng (409)', async () => {
  const now = new Date();
  const mockCampaign = {
    id: 'camp-dh-1',
    templateId: 'tpl-14',
    title: 'Phiếu ĐH',
    audienceType: 'student',
    educationLevelScope: 'undergraduate',
    status: 'active',
    startAt: new Date(now.getTime() - 3600 * 1000),
    endAt: new Date(now.getTime() + 86400 * 1000)
  };

  // 1) Học viên Cao học (SĐH, ID_he = 3) bị chặn 403
  await assert.rejects(
    () =>
      submitSurveyResponse({
        user: { id: 'hv-sdh-1', username: 'CH32001', role: 'student' },
        campaignId: 'camp-dh-1',
        answers: [],
        deps: {
          SurveyCampaign: { findByPk: async () => mockCampaign },
          resolveProfile: async () => ({ role: 'student', heId: 3, educationLevel: 'postgraduate' })
        }
      }),
    (err) => err.status === 403
  );

  // 2) SV ĐH đã nộp rồi bị chặn 409
  await assert.rejects(
    () =>
      submitSurveyResponse({
        user: { id: 'sv-dh-1', username: 'DTC001', role: 'student' },
        campaignId: 'camp-dh-1',
        targetKey: 'mon_888',
        answers: [],
        deps: {
          SurveyCampaign: { findByPk: async () => mockCampaign },
          SurveyParticipation: { findOne: async () => ({ id: 'existing' }) },
          resolveProfile: async () => ({ role: 'student', heId: 4, educationLevel: 'undergraduate' })
        }
      }),
    (err) => err.status === 409
  );
});

test('surveyAnalyticsService: ngưỡng ẩn danh >= 5 phiếu, lọc phiếu đối phó & xuất Excel (.xlsx) hợp lệ', async () => {
  const camp = {
    id: 'camp-1',
    code: 'KS_GV_DV_2026',
    title: 'Giảng viên đánh giá đơn vị phục vụ 2026',
    audienceType: 'lecturer',
    educationLevelScope: 'all',
    scopeType: 'support_unit',
    enforcementMode: 'lock_teaching_payment',
    minAnonymityThreshold: 5,
    status: 'active',
    startAt: new Date('2026-12-01'),
    endAt: new Date('2026-12-30')
  };
  const questions = [
    { id: 'q1', questionCode: 'DV1', sectionTitle: 'Thái độ phục vụ', questionText: 'Hỗ trợ kịp thời', questionType: 'likert_5' }
  ];
  // 5 phiếu hợp lệ + 1 phiếu tích bừa cho Phòng Đào tạo; 2 phiếu (< 5) cho Thư viện
  const responses = [
    ...Array.from({ length: 5 }, (_, i) => ({
      targetKey: 'dept_5',
      targetType: 'support_unit',
      targetName: 'PHÒNG ĐÀO TẠO',
      avgScore: 4.5,
      qualityFlag: 'valid',
      openFeedback: `Góp ý ${i + 1}`,
      answersJson: [{ questionId: 'q1', score: 4 + (i % 2) }]
    })),
    {
      targetKey: 'dept_5',
      targetType: 'support_unit',
      targetName: 'PHÒNG ĐÀO TẠO',
      avgScore: 1.0,
      qualityFlag: 'suspect_fast',
      openFeedback: 'Tích bừa',
      answersJson: [{ questionId: 'q1', score: 1 }]
    },
    {
      targetKey: 'dept_9',
      targetType: 'support_unit',
      targetName: 'THƯ VIỆN',
      avgScore: 4.0,
      qualityFlag: 'valid',
      openFeedback: 'Nhạy cảm không được hiện vì < 5 phiếu',
      answersJson: [{ questionId: 'q1', score: 4 }]
    }
  ];

  const deps = {
    SurveyCampaign: { findByPk: async () => camp },
    SurveyQuestion: { findAll: async () => questions },
    SurveyResponse: { findAll: async () => responses }
  };

  // Lọc bỏ phiếu đối phó (excludeFlagged = true)
  const analytics = await getCampaignAnalytics('camp-1', { excludeFlagged: true, deps });
  assert.equal(analytics.summary.totalResponsesRaw, 7);
  assert.equal(analytics.summary.flaggedResponses, 1);
  assert.equal(analytics.summary.analyzedResponses, 6);

  const pdt = analytics.targetStats.find((t) => t.targetKey === 'dept_5');
  const tv = analytics.targetStats.find((t) => t.targetKey === 'dept_9');
  assert.equal(pdt.anonymityProtected, false);
  assert.equal(pdt.openFeedbacks.length, 5);
  // Thư viện mới có 1 phiếu (< 5) -> ẨN góp ý mở để bảo vệ danh tính!
  assert.equal(tv.anonymityProtected, true);
  assert.equal(tv.openFeedbacks.length, 0);

  // Xuất Excel .xlsx hợp lệ (ZIP signature PK)
  const xlsx = await exportCampaignReportXlsx('camp-1', { excludeFlagged: true, deps });
  assert.ok(Buffer.isBuffer(xlsx.buffer));
  assert.equal(xlsx.buffer.slice(0, 2).toString('utf8'), 'PK');
  assert.ok(xlsx.filename.endsWith('.xlsx'));
});

test('surveyAnalyticsService: Cron nhắc hạn trước 24h đẩy Push chỉ cho người chưa hoàn thành (chống trùng)', async () => {
  const now = new Date('2026-12-29T10:00:00Z');
  const queued = [];
  const seenKeys = new Set();

  const res = await sendSurveyDeadlineReminders({
    now,
    deps: {
      SurveyCampaign: {
        findAll: async () => [
          {
            id: 'c-24h',
            title: 'Khảo sát HK1',
            audienceType: 'student',
            status: 'active',
            startAt: new Date('2026-12-01T00:00:00Z'),
            endAt: new Date('2026-12-30T02:00:00Z') // còn 16 giờ -> mốc 24h
          }
        ]
      },
      SurveyParticipation: {
        findAll: async () => [{ userId: 'u-done' }]
      },
      User: {
        findAll: async () => [
          { id: 'u-done', username: 'SV1', role: 'student' },
          { id: 'u-pending', username: 'SV2', role: 'student' }
        ]
      },
      DeviceToken: {
        findAll: async ({ where }) => (where.userId === 'u-pending' ? [{ token: 'ExponentPushToken[abc]' }] : [])
      },
      NotificationOutbox: {
        findOrCreate: async ({ where, defaults }) => {
          if (seenKeys.has(where.dedupeKey)) return [defaults, false];
          seenKeys.add(where.dedupeKey);
          queued.push(defaults);
          return [defaults, true];
        }
      }
    }
  });

  assert.equal(res.queuedPushes, 1);
  assert.equal(queued[0].userId, 'u-pending');
  assert.equal(queued[0].type, 'survey_reminder');
});
