const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');
const SurveyTemplate = require('./SurveyTemplate');

/**
 * Câu hỏi chi tiết thuộc một mẫu khảo sát (SurveyTemplate)
 */
const SurveyQuestion = sequelize.define(
  'SurveyQuestion',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true
    },
    templateId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'SurveyTemplates', key: 'id' },
      onDelete: 'CASCADE'
    },
    sectionCode: {
      type: DataTypes.STRING(50),
      allowNull: true
    },
    sectionTitle: {
      type: DataTypes.STRING(500),
      allowNull: true
    },
    questionCode: {
      type: DataTypes.STRING(50),
      allowNull: true
    },
    questionText: {
      type: DataTypes.TEXT,
      allowNull: false
    },
    questionType: {
      type: DataTypes.ENUM('likert_5', 'single_choice', 'multi_choice', 'rating_5', 'text'),
      allowNull: false,
      defaultValue: 'likert_5'
    },
    optionsJson: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: []
    },
    isRequired: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true
    },
    isScored: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true
    },
    allowOtherText: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false
    },
    tuafCauHoiId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    sortOrder: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0
    }
  },
  {
    tableName: 'SurveyQuestions',
    indexes: [
      { fields: ['templateId', 'sortOrder'] },
      { fields: ['tuafCauHoiId'] }
    ]
  }
);

SurveyTemplate.hasMany(SurveyQuestion, { foreignKey: 'templateId', as: 'questions', onDelete: 'CASCADE' });
SurveyQuestion.belongsTo(SurveyTemplate, { foreignKey: 'templateId', as: 'template' });

module.exports = SurveyQuestion;
