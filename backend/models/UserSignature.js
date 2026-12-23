const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

/**
 * Kho lưu mẫu Chữ ký điện tử gắn định danh tài khoản (SV, GVCN, Ban Chủ nhiệm Khoa, Cán bộ).
 * Hỗ trợ vẽ tay trên màn hình cảm ứng ('draw') hoặc tải ảnh chữ ký ('upload').
 */
const UserSignature = sequelize.define(
  'UserSignature',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      comment: 'FK Users.id — mỗi tài khoản lưu 1 mẫu chữ ký đang kích hoạt',
    },
    username: {
      type: DataTypes.STRING(80),
      allowNull: false,
      defaultValue: '',
    },
    fullName: {
      type: DataTypes.STRING(150),
      allowNull: false,
      defaultValue: '',
    },
    role: {
      type: DataTypes.STRING(30),
      allowNull: false,
      defaultValue: 'student',
    },
    method: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'draw',
      comment: 'draw | upload',
    },
    signatureUrl: {
      type: DataTypes.TEXT,
      allowNull: false,
      comment: 'Đường dẫn ảnh PNG chữ ký lưu trên server (/uploads/onegate/signatures/...)',
    },
    signatureDataUri: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
      comment: 'Data URI PNG nhỏ (tối ưu nhúng nhanh vào PDF và hiển thị trên Mobile)',
    },
    signatureHash: {
      type: DataTypes.STRING(64),
      allowNull: false,
      defaultValue: '',
      comment: 'SHA-256 gắn định danh tài khoản + ảnh chữ ký để kiểm chứng toàn vẹn',
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    indexes: [
      { unique: true, fields: ['userId'], name: 'unique_user_signature_userid' },
      { fields: ['username'], name: 'user_signature_username_idx' },
    ],
  }
);

module.exports = UserSignature;
