const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');
const SurveyTemplate = require('./SurveyTemplate');

/**
 * Đợt khảo sát / đánh giá (gắn bộ câu hỏi + phạm vi đối tượng/hệ đào tạo + cấu hình chế tài)
 */
const SurveyCampaign = sequelize.define(
  'SurveyCampaign',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true
    },
    code: {
      type: DataTypes.STRING(100),
      allowNull: false,
      unique: true
    },
    title: {
      type: DataTypes.STRING(500),
      allowNull: false
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    templateId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'SurveyTemplates', key: 'id' }
    },
    audienceType: {
      type: DataTypes.ENUM('student', 'postgraduate', 'lecturer', 'staff', 'all'),
      allowNull: false,
      defaultValue: 'student'
    },
    educationLevelScope: {
      type: DataTypes.ENUM('all', 'undergraduate', 'postgraduate'),
      allowNull: false,
      defaultValue: 'all'
    },
    allowedHeIds: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: null
    },
    targetCohorts: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: null
    },
    onlyGraduating: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false
    },
    scopeType: {
      type: DataTypes.ENUM('course_evaluation', 'support_unit', 'general', 'graduation'),
      allowNull: false,
      defaultValue: 'course_evaluation'
    },
    semester: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    schoolYear: {
      type: DataTypes.STRING(30),
      allowNull: true
    },
    startAt: {
      type: DataTypes.DATE,
      allowNull: false
    },
    endAt: {
      type: DataTypes.DATE,
      allowNull: false
    },
    status: {
      type: DataTypes.ENUM('draft', 'active', 'closed'),
      allowNull: false,
      defaultValue: 'draft'
    },
    enforcementMode: {
      type: DataTypes.ENUM('none', 'soft_nudge', 'lock_course_grade', 'lock_onestop', 'lock_teaching_payment'),
      allowNull: false,
      defaultValue: 'soft_nudge'
    },
    minAnonymityThreshold: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 5
    },
    tuafPhamViId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    createdBy: {
      type: DataTypes.STRING(100),
      allowNull: true
    }
  },
  {
    tableName: 'SurveyCampaigns',
    indexes: [
      { fields: ['status', 'startAt', 'endAt'] },
      { fields: ['audienceType', 'educationLevelScope'] },
      { fields: ['scopeType', 'semester', 'schoolYear'] }
    ]
  }
);

SurveyTemplate.hasMany(SurveyCampaign, { foreignKey: 'templateId', as: 'campaigns' });
SurveyCampaign.belongsTo(SurveyTemplate, { foreignKey: 'templateId', as: 'template' });

module.exports = SurveyCampaign;
