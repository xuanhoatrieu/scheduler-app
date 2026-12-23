const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { adminLocalGuard } = require('../middleware/adminAuth');

// 0. Xác thực Mật khẩu Quản trị viên (Public endpoint for Admin Login Gate)
router.post('/login', (req, res) => {
  const { password } = req.body;
  const adminKey = process.env.ADMIN_SECRET_KEY || 'tuafadmin2026';
  if (password && String(password).trim() === adminKey) {
    return res.json({
      success: true,
      message: 'Xác thực quản trị viên thành công!',
      key: adminKey
    });
  }
  return res.status(401).json({
    success: false,
    message: 'Mật khẩu quản trị viên không chính xác!'
  });
});

// Toàn bộ Admin API phải đi qua Local Guard (bắt buộc có secret key)
router.use(adminLocalGuard);

// 1. Quản lý cấu hình (Config Management)
router.get('/configs', (req, res) => adminController.getConfigs(req, res));
router.put('/configs', (req, res) => adminController.updateConfigs(req, res));

// 2. Kiểm thử kết nối tức thời (Live Test Connection)
router.post('/test-connection', (req, res) => adminController.testConnection(req, res));
router.post('/email/test', (req, res) => adminController.testSendEmail(req, res));

// 3. Giám sát hệ thống & Sức khỏe (Health & Stats)
router.get('/health', (req, res) => adminController.getHealth(req, res));

// 4. Tra cứu & Đồng bộ người dùng (User Inspection & Force Sync)
router.get('/users/inspect', (req, res) => adminController.inspectUser(req, res));
router.post('/users/sync', (req, res) => adminController.forceSyncUser(req, res));

// 5. Khung CTĐT & Đối soát (Curriculum Master & Diff)
router.get('/curriculum/filters', (req, res) => adminController.getCurriculumFilters(req, res));
router.get('/curriculum/cohorts', (req, res) => adminController.getCohorts(req, res));
router.get('/curriculum/majors', (req, res) => adminController.getMajorsByCohort(req, res));
router.get('/curriculum/classes', (req, res) => adminController.getClassesByCurriculum(req, res));
router.post('/curriculum/parse-sample', (req, res) => adminController.parseSampleCurriculum(req, res));
router.post('/curriculum/compare', (req, res) => adminController.compareCurriculum(req, res));
router.post('/curriculum/save', (req, res) => adminController.saveMasterCurriculum(req, res));
router.get('/curriculum/master', (req, res) => adminController.getMasterCurriculum(req, res));

// 6. Quản lý tài khoản Thanh tra (Inspector Account Management)
router.get('/inspectors', (req, res) => adminController.getInspectors(req, res));
router.post('/inspectors', (req, res) => adminController.createInspector(req, res));
router.put('/inspectors/:id', (req, res) => adminController.updateInspector(req, res));
router.put('/inspectors/:id/password', (req, res) => adminController.changeInspectorPassword(req, res));
router.delete('/inspectors/:id', (req, res) => adminController.deleteInspector(req, res));
router.get('/inspectors/lookup', (req, res) => adminController.lookupTuafStaff(req, res));

// 7. Đẩy thông báo tới SV / lớp / khóa / toàn trường / giảng viên (thêm lớp khóa an toàn riêng)
router.use('/announcements', require('./adminAnnouncements'));

// 8. Quản trị Phân hệ Hành chính Một cửa Số (One-Stop Service Catalog & SLA Dashboard)
const { oneStopAdminRouter } = require('./oneStopRoutes');
router.use('/services', oneStopAdminRouter);

// 9. Quản trị Phân hệ Khảo sát & Đánh giá Chất lượng (QLDG Sync, Import, Đợt, Báo cáo Excel)
const { surveyAdminRouter } = require('./surveyRoutes');
router.use('/surveys', surveyAdminRouter);

module.exports = router;
