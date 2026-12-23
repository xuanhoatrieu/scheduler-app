const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

const AttendanceSession = sequelize.define('AttendanceSession', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true
  },
  scheduleId: {
    type: DataTypes.UUID,
    allowNull: false
  },
  idLopTc: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null,
    comment: 'ID_lop_tc từ SQL Server TUAF để gộp lũy kế điểm danh nhiều buổi cùng lớp học phần'
  },
  classCode: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: ''
  },
  courseName: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: ''
  },
  date: {
    type: DataTypes.DATEONLY,
    allowNull: false
  },
  periodText: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: ''
  },
  sessionPeriods: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 3,
    comment: 'Số tiết của buổi học này'
  },
  totalCoursePeriods: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 45,
    comment: 'Tổng số tiết của học phần (dùng tính ngưỡng 20%)'
  },
  lateDefaultPeriods: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1,
    comment: 'Số tiết quy đổi mặc định khi đi muộn của buổi này (0 hoặc 1)'
  },
  lecturerId: {
    type: DataTypes.UUID,
    allowNull: false
  },
  lecturerName: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: ''
  },
  totalStudents: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0
  },
  presentCount: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0
  },
  absentCount: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0
  },
  excusedCount: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0
  },
  lateCount: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0
  },
  warningCount: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
    comment: 'Số SV đạt mức cảnh báo (>=15% hoặc >=20%)'
  }
}, {
  indexes: [
    {
      unique: true,
      fields: ['scheduleId', 'date'],
      name: 'unique_attendance_session_schedule_date'
    },
    {
      fields: ['idLopTc', 'date'],
      name: 'attendance_session_loptc_date_index'
    },
    {
      fields: ['lecturerId', 'date'],
      name: 'attendance_session_lecturer_date_index'
    }
  ]
});

module.exports = AttendanceSession;
