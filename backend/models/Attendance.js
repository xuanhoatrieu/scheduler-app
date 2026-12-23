const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/db');

const Attendance = sequelize.define('Attendance', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true
  },
  date: {
    type: DataTypes.DATEONLY,
    allowNull: false
  },
  scheduleId: {
    type: DataTypes.UUID,
    allowNull: false
  },
  lecturerId: {
    type: DataTypes.UUID,
    allowNull: false
  },
  inspectorId: {
    type: DataTypes.UUID,
    allowNull: false
  },
  checkInTime: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null
  },
  checkOutTime: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null
  },
  scheduledStart: {
    type: DataTypes.STRING,
    allowNull: false,
    comment: 'Gio quy dinh bat dau (VD: 07:00)'
  },
  scheduledEnd: {
    type: DataTypes.STRING,
    allowNull: false,
    comment: 'Gio quy dinh ket thuc (VD: 10:45)'
  },
  status: {
    type: DataTypes.ENUM('pending', 'on_time', 'late', 'early_leave', 'absent', 'exempt', 'rescheduled', 'substitute', 'lms'),
    allowNull: false,
    defaultValue: 'pending'
  },
  lateMinutes: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
    comment: 'So phut di muon'
  },
  earlyMinutes: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
    comment: 'So phut ve som'
  },
  hasPermission: {
    type: DataTypes.BOOLEAN,
    allowNull: true,
    defaultValue: null,
    comment: 'true = Co phep (co de nghi), false = Khong phep (tu y doi), null = khong ap dung'
  },
  rescheduledDate: {
    type: DataTypes.DATEONLY,
    allowNull: true,
    defaultValue: null,
    comment: 'Ngay doi gio hoac hoc bu'
  },
  rescheduledReason: {
    type: DataTypes.TEXT,
    allowNull: true,
    defaultValue: '',
    comment: 'Ly do doi gio / hoc bu'
  },
  substituteTeacher: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: '',
    comment: 'Ten giang vien day thay neu co'
  },
  note: {
    type: DataTypes.TEXT,
    allowNull: true,
    defaultValue: ''
  },
  semester: {
    type: DataTypes.STRING,
    allowNull: false
  },
  schoolYear: {
    type: DataTypes.STRING,
    allowNull: false
  },
  alertSentAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
    comment: 'Thoi diem gui canh bao (Email + Push) gan nhat cho giang vien'
  },
  alertLastSignature: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: '',
    comment: 'Chu ky trang thai loi da gui canh bao de chong gui trung'
  },
  alertEmailStatus: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: '',
    comment: 'sent | skipped | failed | no_school_email'
  },
  alertPushStatus: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: '',
    comment: 'queued | skipped | no_device | failed'
  }
}, {
  indexes: [
    {
      unique: true,
      fields: ['scheduleId', 'date'],
      name: 'unique_schedule_date'
    },
    {
      fields: ['date'],
      name: 'attendance_date_index'
    },
    {
      fields: ['lecturerId'],
      name: 'attendance_lecturer_index'
    }
  ]
});

module.exports = Attendance;
