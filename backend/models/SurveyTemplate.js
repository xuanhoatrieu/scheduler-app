const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

/**
 * Mẫu bộ câu hỏi khảo sát (lấy từ QLDG CSDL TUAF hoặc Import từ file JSON/CSV/Excel)
 */
const SurveyTemplate = sequelize.define(
  'SurveyTemplate',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true
    },
    code: {
      type: DataTypes.STRING(80),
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
    sourceType: {
      type: DataTypes.ENUM('tuaf_qldg', 'imported', 'manual'),
      allowNull: false,
      defaultValue: 'manual'
    },
    tuafLoaiDanhGiaId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    audienceType: {
      type: DataTypes.ENUM('student', 'postgraduate', 'lecturer', 'staff', 'external', 'all'),
      allowNull: false,
      defaultValue: 'student'
    },
    educationLevelScope: {
      type: DataTypes.ENUM('all', 'undergraduate', 'postgraduate'),
      allowNull: false,
      defaultValue: 'all'
    },
    scopeType: {
      type: DataTypes.ENUM('course_evaluation', 'support_unit', 'general', 'graduation'),
      allowNull: false,
      defaultValue: 'general'
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true
    },
    metaJson: {
      type: DataTypes.JSONB,
      allowNull: true
    }
  },
  {
    tableName: 'SurveyTemplates',
    indexes: [
      { fields: ['sourceType'] },
      { fields: ['tuafLoaiDanhGiaId'] },
      { fields: ['audienceType', 'educationLevelScope'] }
    ]
  }
);

module.exports = SurveyTemplate;
