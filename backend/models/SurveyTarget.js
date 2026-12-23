const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');
const SurveyCampaign = require('./SurveyCampaign');

/**
 * Đối tượng cụ thể được đánh giá trong 1 đợt khảo sát
 * (VD: Phòng Đào tạo, Phòng CTSV, Thư viện... cho đợt đánh giá đơn vị phục vụ)
 */
const SurveyTarget = sequelize.define(
  'SurveyTarget',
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
    targetKey: {
      type: DataTypes.STRING(120),
      allowNull: false
    },
    targetType: {
      type: DataTypes.ENUM('course_section', 'support_unit', 'lecturer', 'general'),
      allowNull: false,
      defaultValue: 'support_unit'
    },
    targetName: {
      type: DataTypes.STRING(300),
      allowNull: false
    },
    targetSubTitle: {
      type: DataTypes.STRING(300),
      allowNull: true
    },
    tuafRefId: {
      type: DataTypes.STRING(100),
      allowNull: true
    },
    metaJson: {
      type: DataTypes.JSONB,
      allowNull: true
    }
  },
  {
    tableName: 'SurveyTargets',
    indexes: [
      { unique: true, fields: ['campaignId', 'targetKey'] }
    ]
  }
);

SurveyCampaign.hasMany(SurveyTarget, { foreignKey: 'campaignId', as: 'targets', onDelete: 'CASCADE' });
SurveyTarget.belongsTo(SurveyCampaign, { foreignKey: 'campaignId', as: 'campaign' });

module.exports = SurveyTarget;
