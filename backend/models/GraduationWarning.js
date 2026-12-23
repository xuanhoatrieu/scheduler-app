const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

/**
 * Bảng lưu kết quả đánh giá & cảnh báo sớm tình trạng học tập SV sắp ra trường
 * phục vụ hiển thị nhanh cho Sinh viên, GVCN và Ban Chủ nhiệm Khoa.
 */
const GraduationWarning = sequelize.define(
  'GraduationWarning',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    studentCode: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    studentUserId: {
      type: DataTypes.UUID,
      allowNull: true,
      defaultValue: null,
    },
    studentName: {
      type: DataTypes.STRING(150),
      allowNull: false,
      defaultValue: '',
    },
    studentClass: {
      type: DataTypes.STRING(100),
      allowNull: true,
      defaultValue: '',
    },
    idLop: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
    },
    facultyName: {
      type: DataTypes.STRING(180),
      allowNull: true,
      defaultValue: '',
    },
    cohort: {
      type: DataTypes.STRING(20),
      allowNull: true,
      defaultValue: '',
    },
    degreeType: {
      type: DataTypes.STRING(24),
      allowNull: false,
      defaultValue: 'bachelor',
    },
    degreeLabel: {
      type: DataTypes.STRING(50),
      allowNull: false,
      defaultValue: 'Cử nhân',
    },
    totalCreditsRequired: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 120,
    },
    passedCredits: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    missingCredits: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    progressPercent: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    cpa: {
      type: DataTypes.FLOAT,
      allowNull: true,
      defaultValue: null,
    },
    failedCoursesCount: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    failedCoursesJson: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    missingStandardsJson: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    riskLevel: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'safe',
      comment: 'safe | attention | high_risk',
    },
    recommendationsJson: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    evaluatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
    lastNotifiedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
  },
  {
    indexes: [
      { unique: true, fields: ['studentCode'], name: 'unique_graduation_warning_student_code' },
      { fields: ['idLop'], name: 'grad_warn_idlop_idx' },
      { fields: ['facultyName'], name: 'grad_warn_faculty_idx' },
      { fields: ['riskLevel'], name: 'grad_warn_risk_idx' },
    ],
  }
);

module.exports = GraduationWarning;
