const { Sequelize } = require('sequelize');

// Connection string — MUST be provided via environment variable
const DB_URI = process.env.DB_URI;
if (!DB_URI) {
  console.error('❌ DB_URI environment variable is required!');
  process.exit(1);
}

const isDev = process.env.NODE_ENV !== 'production';

const sequelize = new Sequelize(DB_URI, {
  logging: isDev ? console.log : false,
  define: {
    timestamps: true // Tự động thêm createdAt và updatedAt cho mọi bảng
  }
});

const connectDB = async () => {
  try {
    // Đăng ký các models với Sequelize instance
    require('../models/User');
    require('../models/Schedule');
    require('../models/Exam');
    require('../models/Grade');
    require('../models/Finance');
    require('../models/Attendance');
    require('../models/DiemRenLuyen');
    require('../models/Curriculum');
    require('../models/MasterCurriculum');
    require('../models/AttendanceSession');
    require('../models/StudentAttendance');
    require('../models/HomeroomNotification');
    require('../models/News');
    require('../models/SystemConfig');
    require('../models/Document');
    require('../models/DeviceToken');
    require('../models/NotificationOutbox');
    require('../models/UserNotifyState');
    require('../models/Announcement');
    require('../models/AnnouncementRecipient');
    require('../models/ExamViolation');
    require('../models/ExamRoomInspection');
    require('../models/ServiceCatalog');
    require('../models/ServiceRequest');
    require('../models/ServiceRequestLog');
    require('../models/UserSignature');
    require('../models/FacultyLeader');
    require('../models/GraduationWarning');
    require('../models/SurveyTemplate');
    require('../models/SurveyQuestion');
    require('../models/SurveyCampaign');
    require('../models/SurveyTarget');
    require('../models/SurveyParticipation');
    require('../models/SurveyResponse');

    await sequelize.authenticate();
    console.log('📡 PostgreSQL Connected successfully via Sequelize ORM!');
    
    // Tự động đồng bộ cấu trúc các bảng và thêm các cột mới còn thiếu (tuafStudentId, periodText, ...)
    await sequelize.query('ALTER TABLE "Exams" ADD COLUMN IF NOT EXISTS "idDotThiPhong" INTEGER;').catch(e => console.warn('⚠️ [Migration] Exams.idDotThiPhong:', e.message));
    await sequelize.query(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_Attendances_status') THEN ALTER TYPE "enum_Attendances_status" ADD VALUE IF NOT EXISTS 'lms'; END IF; END $$;`).catch(e => console.warn('⚠️ [Migration] enum_Attendances_status.lms:', e.message));
    await sequelize.sync({ alter: true });
    console.log('✅ All database models synchronized successfully.');
  } catch (error) {
    console.error('❌ Database connection failed:', error.message);
    process.exit(1);
  }
};

module.exports = { sequelize, connectDB };
