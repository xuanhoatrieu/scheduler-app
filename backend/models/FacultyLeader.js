const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

/**
 * Bảng cấu hình Ban Chủ nhiệm Khoa (Trưởng khoa / Phó Trưởng khoa phụ trách ký duyệt đơn
 * Một cửa & nhận báo cáo Cảnh báo sớm sinh viên sắp ra trường theo từng Khoa).
 * Bổ sung cho HR_LYLICH khi CSDL trường chưa gắn đầy đủ chức vụ Trưởng/Phó khoa.
 */
const FacultyLeader = sequelize.define(
  'FacultyLeader',
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    facultyId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
      comment: 'ID_khoa trên SQL Server TUAF (dmKhoa)',
    },
    facultyName: {
      type: DataTypes.STRING(180),
      allowNull: false,
      comment: 'Tên khoa (VD: Khoa Chăn nuôi Thú y, Khoa Nông học...)',
    },
    leaderUserId: {
      type: DataTypes.UUID,
      allowNull: true,
      defaultValue: null,
      comment: 'FK Users.id nếu cán bộ đã đăng nhập App',
    },
    leaderUsername: {
      type: DataTypes.STRING(80),
      allowNull: false,
      comment: 'Mã tài khoản / Ma_cb của Trưởng khoa hoặc Phó Trưởng khoa',
    },
    leaderFullName: {
      type: DataTypes.STRING(150),
      allowNull: false,
      defaultValue: '',
    },
    leaderEmail: {
      type: DataTypes.STRING(150),
      allowNull: true,
      defaultValue: '',
    },
    roleTitle: {
      type: DataTypes.STRING(80),
      allowNull: false,
      defaultValue: 'Trưởng khoa',
      comment: 'Trưởng khoa | Phó Trưởng khoa',
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    indexes: [
      { fields: ['facultyId'], name: 'faculty_leader_faculty_id_idx' },
      { fields: ['facultyName'], name: 'faculty_leader_faculty_name_idx' },
      { fields: ['leaderUsername'], name: 'faculty_leader_username_idx' },
      { unique: true, fields: ['facultyName', 'leaderUsername'], name: 'unique_faculty_leader' },
    ],
  }
);

module.exports = FacultyLeader;
