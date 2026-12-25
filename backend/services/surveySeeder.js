/**
 * Seeder tự động nạp Bộ câu hỏi Khảo sát chuẩn TUAF (từ phiếu mẫu chính thức của Nhà trường)
 * và tạo sẵn 1 đợt khảo sát học phần HK1 2026-2027 (chỉ tạo nếu chưa tồn tại — idempotent).
 */
const { sequelize } = require('../config/db');
const SurveyTemplate = require('../models/SurveyTemplate');
const SurveyQuestion = require('../models/SurveyQuestion');
const SurveyCampaign = require('../models/SurveyCampaign');

const TUAF_OFFICIAL_LIKERT_5_OPTIONS = [
  { value: '1', label: 'Hoàn toàn không đồng ý (Rất không hài lòng)', score: 1 },
  { value: '2', label: 'Không đồng ý (Không hài lòng)', score: 2 },
  { value: '3', label: 'Phân vân (Không có ý kiến)', score: 3 },
  { value: '4', label: 'Đồng ý (Hài lòng)', score: 4 },
  { value: '5', label: 'Hoàn toàn đồng ý (Rất hài lòng)', score: 5 }
];

const TUAF_COURSE_SURVEY_TEMPLATE_DEF = {
  code: 'TUAF_HP_DH_2026',
  title: 'PHIẾU KHẢO SÁT SỰ HÀI LÒNG CỦA NGƯỜI HỌC VỀ HỌC PHẦN/HOẠT ĐỘNG GIẢNG DẠY CỦA GIẢNG VIÊN',
  description:
    'Mục tiêu: Nhằm thu thập ý kiến phản hồi của người học về học phần và hoạt động giảng dạy của giảng viên, phục vụ công tác bảo đảm và cải tiến chất lượng đào tạo. Đối tượng khảo sát: Người học sau khi kết thúc học phần (không quá 2 tuần). Thông tin phản hồi được bảo mật tuyệt đối và chỉ sử dụng cho mục đích cải tiến chất lượng đào tạo.',
  sourceType: 'imported',
  audienceType: 'student',
  educationLevelScope: 'undergraduate',
  scopeType: 'course_evaluation',
  questions: [
    // I. Khảo sát học phần
    {
      sectionCode: 'I',
      sectionTitle: 'I. Khảo sát học phần',
      questionCode: '1',
      questionText: 'Bạn được cung cấp/phổ biến đề cương học phần ngay từ khi bắt đầu học phần',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 1
    },
    {
      sectionCode: 'I',
      sectionTitle: 'I. Khảo sát học phần',
      questionCode: '2',
      questionText: 'Bạn được phổ biến đầy đủ về hình thức, phương pháp, tiêu chí đánh giá kết quả học tập của học phần',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 2
    },
    {
      sectionCode: 'I',
      sectionTitle: 'I. Khảo sát học phần',
      questionCode: '3',
      questionText: 'Cơ sở vật chất (phòng học, trang thiết bị phục vụ giảng dạy, học tập,...) đáp ứng yêu cầu của học phần',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 3
    },

    // II. Các hoạt động giảng dạy của giảng viên
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '4',
      questionText: 'Hoạt động học tập (thảo luận, làm việc nhóm, bài tập tình huống,...) giúp người học phát triển tư duy phản biện.',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 4
    },
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '5',
      questionText: 'Các hoạt động học tập giúp bạn hình thành khả năng tự học và học tập suốt đời.',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 5
    },
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '6',
      questionText: 'Nội dung kiểm tra, đánh giá phù hợp với kiến thức và kỹ năng được giảng dạy trong học phần',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 6
    },
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '7',
      questionText: 'Các hoạt động dạy và học giúp người học phát triển tư duy sáng tạo và tinh thần khởi nghiệp',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 7
    },
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '8',
      questionText: 'Giảng viên sử dụng đa dạng các phương pháp đánh giá để kiểm tra kết quả học tập',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 8
    },
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '9',
      questionText: 'Kết quả đánh giá được phản hồi kịp thời giúp người học cải thiện việc học tập, phương pháp học tập',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 9
    },
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '10',
      questionText: 'Việc đánh giá kết quả học tập của người học được thực hiện khách quan, chính xác, công bằng và công khai',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 10
    },
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '11',
      questionText: 'Giảng viên giảng dạy và hướng dẫn hiệu quả, giúp người học đảm bảo tiến độ học tập của học phần',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 11
    },
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '12',
      questionText: 'Giảng viên thực hiện nghiêm túc giờ giảng theo kế hoạch',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 12
    },
    {
      sectionCode: 'II',
      sectionTitle: 'II. Các hoạt động giảng dạy của giảng viên',
      questionCode: '13',
      questionText: 'Bạn hài lòng về chất lượng, hiệu quả giảng dạy, hướng dẫn của giảng viên đối với tiến bộ học tập của bản thân',
      questionType: 'likert_5',
      optionsJson: TUAF_OFFICIAL_LIKERT_5_OPTIONS,
      isRequired: true,
      isScored: true,
      sortOrder: 13
    },

    // III. Ý kiến đóng góp mở (3 câu hỏi tự luận cuối phiếu)
    {
      sectionCode: 'III',
      sectionTitle: 'III. Ý kiến đóng góp của người học',
      questionCode: '14',
      questionText: 'Một số điều mà bạn TÂM ĐẮC ở giảng viên dạy học phần này:',
      questionType: 'text',
      optionsJson: [],
      isRequired: false,
      isScored: false,
      sortOrder: 14
    },
    {
      sectionCode: 'III',
      sectionTitle: 'III. Ý kiến đóng góp của người học',
      questionCode: '15',
      questionText: 'Điều bạn KHÔNG HÀI LÒNG NHẤT về giảng viên giảng dạy học phần này:',
      questionType: 'text',
      optionsJson: [],
      isRequired: false,
      isScored: false,
      sortOrder: 15
    },
    {
      sectionCode: 'III',
      sectionTitle: 'III. Ý kiến đóng góp của người học',
      questionCode: '16',
      questionText: 'Những góp ý cụ thể để nâng cao chất lượng giảng dạy của học phần?',
      questionType: 'text',
      optionsJson: [],
      isRequired: false,
      isScored: false,
      sortOrder: 16
    }
  ]
};

/**
 * Nạp (hoặc cập nhật) mẫu phiếu chính thức 16 câu và mở sẵn 1 đợt khảo sát học phần để test ngay
 */
async function seedInitialSurveys({ createDefaultTestCampaign = true } = {}) {
  const def = TUAF_COURSE_SURVEY_TEMPLATE_DEF;
  let templateRow = null;

  await sequelize.transaction(async (t) => {
    const [row, created] = await SurveyTemplate.findOrCreate({
      where: { code: def.code },
      defaults: {
        code: def.code,
        title: def.title,
        description: def.description,
        sourceType: def.sourceType,
        audienceType: def.audienceType,
        educationLevelScope: def.educationLevelScope,
        scopeType: def.scopeType,
        isActive: true,
        metaJson: { officialForm: 'TUAF_2026_16Q', seededAt: new Date().toISOString() }
      },
      transaction: t
    });

    if (!created) {
      await row.update(
        {
          title: def.title,
          description: def.description,
          audienceType: def.audienceType,
          educationLevelScope: def.educationLevelScope,
          scopeType: def.scopeType,
          isActive: true
        },
        { transaction: t }
      );
    }

    const existingQCount = await SurveyQuestion.count({ where: { templateId: row.id }, transaction: t });
    if (existingQCount !== def.questions.length) {
      await SurveyQuestion.destroy({ where: { templateId: row.id }, transaction: t });
      await SurveyQuestion.bulkCreate(
        def.questions.map((q) => ({ ...q, templateId: row.id })),
        { transaction: t }
      );
    }
    templateRow = row;
  });

  let campaignRow = null;
  if (createDefaultTestCampaign && templateRow) {
    const [camp] = await SurveyCampaign.findOrCreate({
      where: { code: 'KS_HP_DH_HK1_2026_2027' },
      defaults: {
        code: 'KS_HP_DH_HK1_2026_2027',
        title: 'Khảo sát sự hài lòng của người học về học phần — HK1 năm học 2026-2027 (Đại học)',
        description: def.description,
        templateId: templateRow.id,
        audienceType: 'student',
        educationLevelScope: 'undergraduate',
        allowedHeIds: null,
        targetCohorts: null,
        onlyGraduating: false,
        scopeType: 'course_evaluation',
        semester: 1,
        schoolYear: '2026-2027',
        startAt: new Date('2026-10-01T00:00:00+07:00'),
        endAt: new Date('2027-02-28T23:59:59+07:00'),
        status: 'active',
        enforcementMode: 'lock_course_grade',
        minAnonymityThreshold: 5,
        createdBy: 'system_seed'
      }
    });
    campaignRow = camp;
  }

  return {
    template: templateRow,
    questionCount: def.questions.length,
    campaign: campaignRow
  };
}

module.exports = {
  TUAF_OFFICIAL_LIKERT_5_OPTIONS,
  TUAF_COURSE_SURVEY_TEMPLATE_DEF,
  seedInitialSurveys
};
