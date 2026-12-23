const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');
const SurveyCampaign = require('./SurveyCampaign');

/**
 * BẢNG KẾT QUẢ KHẢO SÁT ẨN DANH TUYỆT ĐỐI (Lớp 2 của kiến trúc Ẩn danh 2 lớp)
 * - TUYỆT ĐỐI KHÔNG chứa userId, username, studentCode hay bất kỳ trường định danh cá nhân nào.
 * - KHÔNG có khóa ngoại tới SurveyParticipations để đảm bảo không thể truy ngược danh tính.
 */
const SurveyResponse = sequelize.define(
  'SurveyResponse',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true
    },
    campaignId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'SurveyCampaigns', key: 'id' },
      onDelete: 'CASCADE'
    },
    templateId: {
      type: DataTypes.UUID,
      allowNull: false
    },
    targetKey: {
      type: DataTypes.STRING(120),
      allowNull: false
    },
    targetType: {
      type: DataTypes.STRING(50),
      allowNull: false,
      defaultValue: 'general'
    },
    targetName: {
      type: DataTypes.STRING(300),
      allowNull: false
    },
    targetMetaJson: {
      type: DataTypes.JSONB,
      allowNull: true
    },
    respondentGroup: {
      type: DataTypes.STRING(40),
      allowNull: false,
      defaultValue: 'undergraduate'
    },
    answersJson: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: []
    },
    avgScore: {
      type: DataTypes.FLOAT,
      allowNull: true
    },
    openFeedback: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    durationSeconds: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    qualityFlag: {
      type: DataTypes.ENUM('valid', 'suspect_fast', 'suspect_straightline'),
      allowNull: false,
      defaultValue: 'valid'
    },
    submittedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW
    }
  },
  {
    tableName: 'SurveyResponses',
    indexes: [
      { fields: ['campaignId', 'targetKey'] },
      { fields: ['campaignId', 'qualityFlag'] }
    ]
  }
);

SurveyCampaign.hasMany(SurveyResponse, { foreignKey: 'campaignId', as: 'responses', onDelete: 'CASCADE' });
SurveyResponse.belongsTo(SurveyCampaign, { foreignKey: 'campaignId', as: 'campaign' });

module.exports = SurveyResponse;
