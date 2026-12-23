const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');
const SurveyCampaign = require('./SurveyCampaign');

/**
 * BẢNG ĐIỂM DANH THAM GIA KHẢO SÁT (Lớp 1 của kiến trúc Ẩn danh 2 lớp)
 * - CHỈ lưu ai đã hoàn thành phiếu nào -> dùng để mở khóa điểm/tiện ích & báo cáo tiến độ.
 * - TUYỆT ĐỐI KHÔNG lưu câu trả lời hay khóa ngoại sang SurveyResponses!
 */
const SurveyParticipation = sequelize.define(
  'SurveyParticipation',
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
    userId: {
      type: DataTypes.UUID,
      allowNull: false
    },
    username: {
      type: DataTypes.STRING(80),
      allowNull: false
    },
    userRole: {
      type: DataTypes.STRING(40),
      allowNull: false
    },
    studentClass: {
      type: DataTypes.STRING(120),
      allowNull: true
    },
    facultyName: {
      type: DataTypes.STRING(200),
      allowNull: true
    },
    educationLevel: {
      type: DataTypes.STRING(40),
      allowNull: true
    },
    heId: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    targetKey: {
      type: DataTypes.STRING(120),
      allowNull: false
    },
    targetName: {
      type: DataTypes.STRING(300),
      allowNull: true
    },
    tuafMonId: {
      type: DataTypes.STRING(60),
      allowNull: true
    },
    source: {
      type: DataTypes.ENUM('app', 'tuaf_web'),
      allowNull: false,
      defaultValue: 'app'
    },
    completedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW
    }
  },
  {
    tableName: 'SurveyParticipations',
    indexes: [
      { unique: true, fields: ['campaignId', 'userId', 'targetKey'] },
      { fields: ['userId', 'tuafMonId'] },
      { fields: ['campaignId', 'studentClass'] },
      { fields: ['campaignId', 'facultyName'] }
    ]
  }
);

SurveyCampaign.hasMany(SurveyParticipation, { foreignKey: 'campaignId', as: 'participations', onDelete: 'CASCADE' });
SurveyParticipation.belongsTo(SurveyCampaign, { foreignKey: 'campaignId', as: 'campaign' });

module.exports = SurveyParticipation;
