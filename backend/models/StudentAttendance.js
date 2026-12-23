const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

const StudentAttendance = sequelize.define('StudentAttendance', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true
  },
  scheduleId: {
    type: DataTypes.UUID,
    allowNull: false
  },
  sessionId: {
    type: DataTypes.UUID,
    allowNull: true,
    defaultValue: null,
    comment: 'FK tới bảng AttendanceSessions'
  },
  idLopTc: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null,
    comment: 'ID_lop_tc từ SQL Server TUAF để cộng dồn lũy kế tiết nghỉ'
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
  studentCode: {
    type: DataTypes.STRING,
    allowNull: false
  },
  studentName: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: ''
  },
  studentClass: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: ''
  },
  status: {
    type: DataTypes.ENUM('present', 'absent', 'late', 'excused'),
    allowNull: false,
    defaultValue: 'present'
  },
  sessionPeriods: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 3,
    comment: 'Tổng số tiết của buổi học'
  },
  absentPeriods: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
    comment: 'Số tiết nghỉ trong buổi (áp dụng cho cả vắng không phép & vắng có phép)'
  },
  latePeriods: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
    comment: 'Số tiết quy đổi đi muộn nếu GV tính vào chuyên cần (0 hoặc 1..N)'
  },
  note: {
    type: DataTypes.TEXT,
    allowNull: true,
    defaultValue: ''
  },
  lecturerId: {
    type: DataTypes.UUID,
    allowNull: false
  }
}, {
  indexes: [
    {
      unique: true,
      fields: ['scheduleId', 'date', 'studentCode'],
      name: 'unique_schedule_date_student'
    },
    {
      fields: ['studentClass', 'date'],
      name: 'student_attendance_class_date_index'
    },
    {
      fields: ['date'],
      name: 'student_attendance_date_index'
    },
    {
      fields: ['lecturerId'],
      name: 'student_attendance_lecturer_index'
    },
    {
      fields: ['idLopTc', 'studentCode'],
      name: 'student_attendance_loptc_student_index'
    },
    {
      fields: ['sessionId'],
      name: 'student_attendance_session_index'
    }
  ]
});

module.exports = StudentAttendance;
