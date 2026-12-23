/**
 * TUAF SQL Queries — READ-ONLY
 * 
 * ⚠️ MODULE NÀY CHỈ CHỨA CÂU LỆNH SELECT
 * ⚠️ TUYỆT ĐỐI KHÔNG VIẾT INSERT, UPDATE, DELETE, DROP, ALTER, EXEC
 * ⚠️ MỌI QUERY ĐỀU QUA safeQuery() VỚI PARAMETERIZED INPUTS
 */

const { sql } = require('./namvietConnector');

// ═══════════════════════════════════════
// SECURITY GUARD — Chặn mọi write operation
// ═══════════════════════════════════════

const FORBIDDEN_KEYWORDS = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|EXEC|EXECUTE|TRUNCATE|CREATE|MERGE)\b/i;

/**
 * Kiểm tra query chỉ chứa SELECT — chặn mọi thao tác ghi
 * @param {string} queryText 
 */
function assertReadOnly(queryText) {
  if (FORBIDDEN_KEYWORDS.test(queryText)) {
    const violation = queryText.match(FORBIDDEN_KEYWORDS)[0];
    console.error(`🚫 [SECURITY] Write operation BLOCKED: "${violation}" detected in query`);
    throw new Error(`SECURITY VIOLATION: Write operation "${violation}" blocked on TUAF SQL Server!`);
  }
}

/**
 * Thực thi query an toàn với parameterized inputs + audit logging
 * @param {sql.ConnectionPool} pool 
 * @param {string} queryText - SQL SELECT query
 * @param {Array} inputs - [{ name, type, value }]
 * @param {Object} context - { username } cho audit log
 * @returns {Promise<sql.IResult>}
 */
async function safeQuery(pool, queryText, inputs = [], context = {}) {
  assertReadOnly(queryText);

  const startTime = Date.now();
  const request = pool.request();

  for (const { name, type, value } of inputs) {
    request.input(name, type, value);
  }

  try {
    const result = await request.query(queryText);
    const duration = Date.now() - startTime;

    // Audit log (không log giá trị params — bảo mật)
    if (duration > 5000) {
      console.warn(`⚠️ [TUAF Query] Slow query (${duration}ms): ${queryText.substring(0, 80)}...`);
    }

    return result;
  } catch (err) {
    console.error(`❌ [TUAF Query] Error: ${err.message} | Query: ${queryText.substring(0, 80)}`);
    throw err;
  }
}

// ═══════════════════════════════════════
// LOOKUP QUERIES — Tìm ID sinh viên / giảng viên
// ═══════════════════════════════════════

/**
 * Tìm ID_sv (UUID) từ mã sinh viên
 * @param {sql.ConnectionPool} pool
 * @param {string} maSv - Mã sinh viên (VD: "dtn24cn04004")
 * @returns {Object|null} { ID_sv, Ho_ten, Ma_lop, Email, EmailTruong }
 */
async function findStudentId(pool, maSv) {
  const result = await safeQuery(pool,
    `SELECT TOP 1 ID_sv, Ma_sv, Ho_ten, Ma_lop, Email, EmailTruong, Nam_nhap_hoc
     FROM STU_HoSoSinhVien
     WHERE UPPER(Ma_sv) = UPPER(@maSv)`,
    [{ name: 'maSv', type: sql.NVarChar(50), value: maSv }],
    { username: maSv }
  );
  return result.recordset[0] || null;
}

/**
 * Lấy thông tin chi tiết sinh viên
 */
async function getStudentInfo(pool, idSv) {
  const result = await safeQuery(pool,
    `SELECT ID_sv, Ma_sv, Ho_ten, Ma_lop, Email, EmailTruong, Nam_nhap_hoc,
            ID_gioi_tinh, Ngay_sinh, Dienthoai_canhan, ID_nganh_ts
     FROM STU_HoSoSinhVien 
     WHERE ID_sv = @idSv`,
    [{ name: 'idSv', type: sql.UniqueIdentifier, value: idSv }],
    { username: 'system' }
  );
  return result.recordset[0] || null;
}

/**
 * Tìm ID_cb (UUID) từ mã cán bộ/giảng viên
 */
async function findLecturerId(pool, maCb) {
  const result = await safeQuery(pool,
    `SELECT TOP 1 ID_cb, Ma_cb, Ho_ten
     FROM HR_LyLich
     WHERE Ma_cb = @maCb`,
    [{ name: 'maCb', type: sql.NVarChar(50), value: maCb }],
    { username: maCb }
  );
  return result.recordset[0] || null;
}

// ═══════════════════════════════════════
// TERM QUERIES — Đợt đăng ký / kỳ học
// ═══════════════════════════════════════

/**
 * Lấy kỳ học hiện tại đang diễn ra (chính quy, loại 1)
 */
async function getCurrentTerm(pool) {
  const result = await safeQuery(pool,
    `SELECT TOP 1 Ky_dang_ky, Hoc_ky, Nam_hoc, Tu_ngay, Den_ngay, Mo_ta_chi_tiet
     FROM PLAN_HocKyDangKy_TC
     WHERE Tu_ngay <= GETDATE() AND Den_ngay >= GETDATE()
     ORDER BY Ky_dang_ky DESC`,
    [],
    { username: 'system' }
  );

  if (result.recordset.length === 0) {
    // Fallback: lấy kỳ gần nhất đã qua
    const fallback = await safeQuery(pool,
      `SELECT TOP 1 Ky_dang_ky, Hoc_ky, Nam_hoc, Tu_ngay, Den_ngay, Mo_ta_chi_tiet
       FROM PLAN_HocKyDangKy_TC
       WHERE Den_ngay <= GETDATE()
       ORDER BY Ky_dang_ky DESC`,
      [],
      { username: 'system' }
    );
    return fallback.recordset[0] || null;
  }

  return result.recordset[0];
}

// ═══════════════════════════════════════
// PER-STUDENT QUERIES — Dùng khi login (1 SV)
// Lưu ý: TKB filter qua Ky_dang_ky, không phải Hoc_ky/Nam_hoc trực tiếp
// ═══════════════════════════════════════

/**
 * Tìm Ky_dang_ky từ Hoc_ky + Nam_hoc
 * Dùng để bridge giữa app format và DB format
 */
async function findKyDangKy(pool, hocKy, namHoc) {
  const result = await safeQuery(pool,
    `SELECT TOP 1 Ky_dang_ky FROM PLAN_HocKyDangKy_TC
     WHERE Hoc_ky = @hocKy AND Nam_hoc = @namHoc
     ORDER BY Ky_dang_ky DESC`,
    [
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: namHoc }
    ],
    { username: 'system' }
  );
  return result.recordset[0]?.Ky_dang_ky || null;
}

/**
 * Trợ giúp tạo biểu thức lọc Hệ Đào Tạo cho SQL Server
 * @param {string} columnName Tên cột chứa mô tả (Mo_ta_chi_tiet hoặc dt.Mo_ta)
 * @param {string} heDaoTao Mã hệ đào tạo (DHCQ, VLVH, DTTX, SDH, CTTT, ALL)
 */
function getTrainingSystemFilter(columnName, heDaoTao = 'DHCQ') {
  const code = String(heDaoTao || 'DHCQ').toUpperCase();
  if (code === 'ALL') return '1=1';
  if (code === 'VLVH') return `(${columnName} LIKE '%VLVH%')`;
  if (code === 'DTTX') return `(${columnName} LIKE '%DTTX%' OR ${columnName} LIKE N'%ĐTTX%')`;
  if (code === 'SDH') return `(${columnName} LIKE N'%SĐH%' OR ${columnName} LIKE '%SDH%' OR ${columnName} LIKE N'%Thạc%' OR ${columnName} LIKE N'%Tiến%')`;
  if (code === 'CTTT') return `(${columnName} LIKE '%CTTT%')`;
  // DHCQ (Đại học chính quy - Mặc định)
  return `(${columnName} LIKE '%DHCQ%' OR ${columnName} LIKE N'%ĐHCQ%' OR (${columnName} NOT LIKE '%VLVH%' AND ${columnName} NOT LIKE N'%ĐTTX%' AND ${columnName} NOT LIKE '%DTTX%' AND ${columnName} NOT LIKE N'%SĐH%' AND ${columnName} NOT LIKE '%SDH%' AND ${columnName} NOT LIKE '%CTTT%'))`;
}

/**
 * Lấy tất cả Ky_dang_ky cho 1 kỳ (có thể nhiều đợt trong cùng 1 HK), hỗ trợ lọc theo hệ đào tạo
 */
async function findAllKyDangKy(pool, hocKy, namHoc, heDaoTao = 'DHCQ') {
  const cleanNamHoc = String(namHoc || '').replace('_', '-');
  const altNamHoc = cleanNamHoc.replace('-', '_');
  const systemFilter = getTrainingSystemFilter('Mo_ta_chi_tiet', heDaoTao);

  const result = await safeQuery(pool,
    `SELECT Ky_dang_ky FROM PLAN_HocKyDangKy_TC
     WHERE Hoc_ky = @hocKy AND (Nam_hoc = @namHoc OR Nam_hoc = @altNamHoc)
       AND ${systemFilter}
     ORDER BY Ky_dang_ky DESC`,
    [
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: cleanNamHoc },
      { name: 'altNamHoc', type: sql.NVarChar(50), value: altNamHoc }
    ],
    { username: 'system' }
  );
  return result.recordset.map(r => r.Ky_dang_ky);
}

/**
 * Lấy TKB của 1 SV trong 1 kỳ
 * Bảng đăng ký: STU_DanhSachLopTinChi
 * Bảng sự kiện: PLAN_SukiensTinChi_TC
 * Bảng phòng: PLAN_PhongHoc
 */
async function getStudentSchedule(pool, idSv, hocKy, namHoc, heDaoTao = 'DHCQ') {
  // Lấy tất cả Ky_dang_ky cho kỳ này theo hệ đào tạo
  const kyDangKys = await findAllKyDangKy(pool, hocKy, namHoc, heDaoTao);
  if (kyDangKys.length === 0) return [];

  // Build IN clause dynamically (safe — values are integers from DB)
  const kyList = kyDangKys.join(',');

  const result = await safeQuery(pool,
    `SELECT
      sk.Thu, sk.Tiet, sk.So_tiet, sk.Tu_ngay, sk.Den_ngay, sk.Tu_tuan, sk.Den_tuan,
      mh.Ky_hieu AS courseCode, mh.Ten_mon AS courseName,
      COALESCE(ll.Ho_ten, '') AS teacherName,
      mtc.So_tin_chi AS credits,
      COALESCE(
        CASE
          WHEN nha.Ten_nha IS NOT NULL AND nha.Ten_nha NOT LIKE '%Nông Lâm%'
            THEN ph.So_phong + ' (' + nha.Ten_nha + ')'
          ELSE ph.So_phong
        END,
        ph.So_phong,
        ''
      ) AS Phong,
      mtc.Ky_dang_ky,
      ltc.ID_lop_tc, ltc.Ten_lop_hp
    FROM STU_DanhSachLopTinChi ds
    JOIN PLAN_LopTinChi_TC ltc ON ds.ID_lop_tc = ltc.ID_lop_tc
    JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
    JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
    LEFT JOIN PLAN_SukiensTinChi_TC sk ON sk.ID_lop_tc = ltc.ID_lop_tc
    LEFT JOIN dmPhongHoc ph ON sk.ID_phong = ph.ID_phong
    LEFT JOIN dmToaNha nha ON ph.ID_nha = nha.ID_nha
    LEFT JOIN HR_LyLich ll ON COALESCE(sk.ID_cb, ltc.ID_cb) = ll.ID_cb
    WHERE ds.ID_sv = @idSv
      AND ISNULL(ds.Huy_dang_ky, 0) = 0
      AND ISNULL(ltc.Huy_lop, 0) = 0
      AND mtc.Ky_dang_ky IN (${kyList})
    ORDER BY sk.Thu, sk.Tiet`,
    [
      { name: 'idSv', type: sql.NVarChar(50), value: String(idSv) }
    ],
    { username: 'student-schedule' }
  );
  return result.recordset;
}

/**
 * Lấy lịch thi của 1 SV trong 1 kỳ từ phân hệ Tổ chức thi
 * Nối TCT_DotThi_Phong, dmPhongHoc, HR_LyLich để lấy chính xác tên phòng, ca/tiết thi, SBD và giám thị
 */
async function getStudentExams(pool, idSv, hocKy, namHoc, heDaoTao = 'DHCQ') {
  const cleanNamHoc = String(namHoc || '').replace('_', '-');
  const altNamHoc = cleanNamHoc.replace('-', '_');
  const dotThiFilter = getTrainingSystemFilter('dt.Mo_ta', heDaoTao);

  // 1. Thử lấy từ MARK_TochucThiChiTiet_TC kết hợp MARK_ToChucThiPhong_TC & TCT_DotThi_Phong
  const result = await safeQuery(pool,
    `SELECT
      COALESCE(mtp.ID_dot_thi_phong, ct.ID_phong_thi) AS idDotThiPhong,
      COALESCE(mtp.Ngay_thi, dtp.Ngay_thi, thi.Ngay_thi) AS Ngay_thi,
      0 AS Ca_thi,
      COALESCE(NULLIF(mtp.Gio_thi, ''), NULLIF(thi.Gio_thi, ''), '') AS Gio_thi,
      COALESCE(mtp.Tu_tiet, dtp.Tu_tiet) AS Tu_tiet,
      COALESCE(mtp.So_tiet, dtp.So_tiet, thi.So_tiet, 2) AS So_tiet,
      COALESCE(thi.Hinh_thuc_thi, 1) AS Hinh_thuc,
      COALESCE(ht.So_phut_thi, 60) AS So_phut_thi,
      ht.Ten_hinh_thuc,
      COALESCE(thi.Lan_thi, 1) AS Lan_thi,
      COALESCE(thi.Dot_thi, 1) AS Dot_thi,
      CASE 
        WHEN dmph.So_phong IS NOT NULL AND mtp.Ten_phong IS NOT NULL AND dmph.So_phong <> mtp.Ten_phong 
        THEN dmph.So_phong + ' (' + mtp.Ten_phong + ')'
        ELSE COALESCE(dmph.So_phong, mtp.Ten_phong, dtp.Ten_phong, ph.So_phong, '')
      END AS Phong,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName,
      ct.So_bao_danh,
      cb1.Ho_ten AS CbCoiThi1,
      cb2.Ho_ten AS CbCoiThi2
    FROM MARK_TochucThiChiTiet_TC ct
    JOIN MARK_TochucThi_TC thi ON ct.ID_thi = thi.ID_thi
    JOIN dmMonHoc mh ON thi.ID_mon = mh.ID_mon
    LEFT JOIN MARK_ToChucThiPhong_TC mtp ON ct.ID_phong_thi = mtp.ID_phong_thi
    LEFT JOIN TCT_DotThi_Phong dtp ON COALESCE(mtp.ID_dot_thi_phong, ct.ID_phong_thi) = dtp.ID_dot_thi_phong
    LEFT JOIN dmHinhThucThi ht ON thi.Hinh_thuc_thi = ht.ID_hinh_thuc
    LEFT JOIN dmPhongHoc dmph ON COALESCE(mtp.ID_phong, dtp.ID_phong) = dmph.ID_phong
    LEFT JOIN PLAN_PhongHoc ph ON COALESCE(mtp.ID_phong, ct.ID_phong_thi) = ph.ID_phong
    LEFT JOIN HR_LyLich cb1 ON COALESCE(mtp.ID_cb_coi_thi1, dtp.ID_cb_coi_thi1) = cb1.ID_cb
    LEFT JOIN HR_LyLich cb2 ON COALESCE(mtp.ID_cb_coi_thi2, dtp.ID_cb_coi_thi2) = cb2.ID_cb
    WHERE ct.ID_sv = @idSv
      AND thi.Hoc_ky = @hocKy AND (thi.Nam_hoc = @namHoc OR thi.Nam_hoc = @altNamHoc)
    ORDER BY COALESCE(mtp.Ngay_thi, dtp.Ngay_thi, thi.Ngay_thi) ASC, COALESCE(mtp.Tu_tiet, dtp.Tu_tiet) ASC`,
    [
      { name: 'idSv', type: sql.UniqueIdentifier, value: idSv },
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: cleanNamHoc },
      { name: 'altNamHoc', type: sql.NVarChar(50), value: altNamHoc }
    ],
    { username: 'student-exams' }
  );

  if (result.recordset && result.recordset.length > 0) {
    return result.recordset;
  }

  // 2. Fallback: Nếu bảng MARK chưa có, lấy trực tiếp từ TCT_DotThi_ThiSinh (phần mềm xếp lịch thi)
  const fallback = await safeQuery(pool,
    `SELECT
      dtp.ID_dot_thi_phong AS idDotThiPhong,
      dtp.Ngay_thi,
      0 AS Ca_thi,
      COALESCE(NULLIF(mtp.Gio_thi, ''), '') AS Gio_thi,
      dtp.Tu_tiet,
      COALESCE(dtp.So_tiet, mtp.So_tiet, 2) AS So_tiet,
      COALESCE(dtm.ID_hinh_thuc, 1) AS Hinh_thuc,
      COALESCE(ht.So_phut_thi, 60) AS So_phut_thi,
      ht.Ten_hinh_thuc,
      COALESCE(ts.Lan_thi_diem, dt.Lan_thi, 1) AS Lan_thi,
      1 AS Dot_thi,
      CASE 
        WHEN dmph.So_phong IS NOT NULL AND dtp.Ten_phong IS NOT NULL AND dmph.So_phong <> dtp.Ten_phong 
        THEN dmph.So_phong + ' (' + dtp.Ten_phong + ')'
        ELSE COALESCE(dmph.So_phong, dtp.Ten_phong, '')
      END AS Phong,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName,
      ts.SBD AS So_bao_danh,
      cb1.Ho_ten AS CbCoiThi1,
      cb2.Ho_ten AS CbCoiThi2
    FROM TCT_DotThi_ThiSinh ts
    JOIN TCT_DotThi_Phong dtp ON ts.ID_dot_thi_phong = dtp.ID_dot_thi_phong
    JOIN TCT_DotThi dt ON dtp.ID_dot_thi = dt.ID_dot_thi
    LEFT JOIN MARK_ToChucThiPhong_TC mtp ON dtp.ID_dot_thi_phong = mtp.ID_dot_thi_phong
    LEFT JOIN TCT_DotThi_Mon dtm ON (
      dtm.ID_dot_thi = dt.ID_dot_thi
      AND (
        dtp.ID_mons = CAST(dtm.ID_mon AS VARCHAR)
        OR dtp.ID_mons LIKE '%,' + CAST(dtm.ID_mon AS VARCHAR) + ',%'
        OR dtp.ID_mons LIKE CAST(dtm.ID_mon AS VARCHAR) + ',%'
        OR dtp.ID_mons LIKE '%,' + CAST(dtm.ID_mon AS VARCHAR)
      )
    )
    LEFT JOIN dmHinhThucThi ht ON dtm.ID_hinh_thuc = ht.ID_hinh_thuc
    LEFT JOIN dmMonHoc mh ON dtm.ID_mon = mh.ID_mon
    LEFT JOIN dmPhongHoc dmph ON COALESCE(dtp.ID_phong, mtp.ID_phong) = dmph.ID_phong
    LEFT JOIN HR_LyLich cb1 ON COALESCE(dtp.ID_cb_coi_thi1, mtp.ID_cb_coi_thi1) = cb1.ID_cb
    LEFT JOIN HR_LyLich cb2 ON COALESCE(dtp.ID_cb_coi_thi2, mtp.ID_cb_coi_thi2) = cb2.ID_cb
    WHERE ts.ID_sv = @idSv
      AND dt.Hoc_ky = @hocKy AND (dt.Nam_hoc = @namHoc OR dt.Nam_hoc = @altNamHoc)
      AND ${dotThiFilter}
      AND dtp.Ngay_thi IS NOT NULL
    ORDER BY dtp.Ngay_thi ASC, dtp.Tu_tiet ASC`,
    [
      { name: 'idSv', type: sql.UniqueIdentifier, value: idSv },
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: cleanNamHoc },
      { name: 'altNamHoc', type: sql.NVarChar(50), value: altNamHoc }
    ],
    { username: 'student-exams-tct-fallback' }
  );

  return fallback.recordset || [];
}

/**
 * Lấy lịch thi các môn học phần mà Giảng viên phụ trách trong 1 kỳ
 * CƠ CHẾ: Dựa vào TKB để xác định các môn/lớp giảng viên giảng dạy trong kỳ,
 * sau đó đối chiếu với cơ sở dữ liệu lịch thi để trích xuất lịch thi tương ứng.
 */
async function getLecturerExams(pool, idCb, hocKy, namHoc, knownSchedules = null, heDaoTao = 'DHCQ') {
  const cleanNamHoc = String(namHoc || '').replace('_', '-');
  const altNamHoc = cleanNamHoc.replace('-', '_');
  const dotThiFilter = getTrainingSystemFilter('dt.Mo_ta', heDaoTao);

  // 1. Trích xuất danh sách môn / lớp tín chỉ mà Giảng viên giảng dạy trong kỳ này từ TKB
  const classesMap = new Map();

  if (Array.isArray(knownSchedules) && knownSchedules.length > 0) {
    for (const s of knownSchedules) {
      if (s.ID_lop_tc && !classesMap.has(s.ID_lop_tc)) {
        classesMap.set(s.ID_lop_tc, {
          ID_lop_tc: s.ID_lop_tc,
          Ten_lop_hp: s.Ten_lop_hp || '',
          courseCode: s.courseCode || '',
          courseName: s.courseName || '',
          credits: s.credits || 0,
          ID_mon: s.ID_mon || null
        });
      }
    }
  }

  // Nếu chưa có classes từ knownSchedules, truy vấn từ TKB theo kỳ
  if (classesMap.size === 0) {
    const kyDangKys = await findAllKyDangKy(pool, hocKy, namHoc, heDaoTao);
    if (kyDangKys.length === 0) return [];
    const kyList = kyDangKys.join(',');

    const classRes = await safeQuery(pool,
      `SELECT DISTINCT
        ltc.ID_lop_tc,
        ltc.Ten_lop_hp,
        mtc.ID_mon,
        mh.Ky_hieu AS courseCode,
        mh.Ten_mon AS courseName,
        COALESCE(mtc.So_tin_chi, 0) AS credits
      FROM PLAN_SukiensTinChi_TC sk
      JOIN PLAN_LopTinChi_TC ltc ON sk.ID_lop_tc = ltc.ID_lop_tc
      JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
      JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
      WHERE COALESCE(sk.ID_cb, ltc.ID_cb) = @idCb
        AND ISNULL(ltc.Huy_lop, 0) = 0
        AND mtc.Ky_dang_ky IN (${kyList})`,
      [{ name: 'idCb', type: sql.NVarChar(50), value: String(idCb) }],
      { username: 'lecturer-tkb-classes' }
    );
    for (const c of (classRes.recordset || [])) {
      if (c.ID_lop_tc && !classesMap.has(c.ID_lop_tc)) {
        classesMap.set(c.ID_lop_tc, c);
      }
    }
  }

  // Nếu giảng viên không có lớp dạy trong kỳ này -> Không có lịch thi
  if (classesMap.size === 0) {
    return [];
  }

  const lopIds = Array.from(classesMap.keys());
  const lopList = lopIds.join(',');

  // 2. Đối chiếu danh sách lớp học phần vào cơ sở dữ liệu lịch thi
  // Query 1: Bảng tổ chức thi theo lớp học phần (TCT_DotThi_Mon & TCT_DotThi_Phong)
  const res1 = await safeQuery(pool,
    `SELECT DISTINCT
      dtm.ID_lop_tc,
      dtp.ID_dot_thi_phong AS idDotThiPhong,
      dtp.Ngay_thi,
      COALESCE(NULLIF(mtp.Gio_thi, ''), '') AS Gio_thi,
      dtp.Tu_tiet,
      COALESCE(dtp.So_tiet, 2) AS So_tiet,
      COALESCE(dmph.So_phong, dtp.Ten_phong, ph.So_phong, '') AS Phong,
      COALESCE(dtp.Si_so, 0) AS Si_so,
      COALESCE(dtm.ID_hinh_thuc, 1) AS Hinh_thuc,
      COALESCE(ht.So_phut_thi, 60) AS So_phut_thi,
      ht.Ten_hinh_thuc,
      COALESCE(dt.Lan_thi, 1) AS Lan_thi,
      dt.Ten_dot,
      cb1.Ho_ten AS CbCoiThi1,
      cb2.Ho_ten AS CbCoiThi2
    FROM TCT_DotThi_Mon dtm
    JOIN TCT_DotThi dt ON dtm.ID_dot_thi = dt.ID_dot_thi
    JOIN TCT_DotThi_Phong dtp ON (
      dtp.ID_dot_thi = dtm.ID_dot_thi
      AND (
        dtp.ID_lop_tcs = CAST(dtm.ID_lop_tc AS VARCHAR)
        OR dtp.ID_lop_tcs LIKE '%,' + CAST(dtm.ID_lop_tc AS VARCHAR) + ',%'
        OR dtp.ID_lop_tcs LIKE CAST(dtm.ID_lop_tc AS VARCHAR) + ',%'
        OR dtp.ID_lop_tcs LIKE '%,' + CAST(dtm.ID_lop_tc AS VARCHAR)
      )
    )
    LEFT JOIN MARK_ToChucThiPhong_TC mtp ON dtp.ID_dot_thi_phong = mtp.ID_dot_thi_phong
    LEFT JOIN dmHinhThucThi ht ON dtm.ID_hinh_thuc = ht.ID_hinh_thuc
    LEFT JOIN dmPhongHoc dmph ON dtp.ID_phong = dmph.ID_phong
    LEFT JOIN PLAN_PhongHoc ph ON dtp.ID_phong = ph.ID_phong
    LEFT JOIN HR_LyLich cb1 ON dtp.ID_cb_coi_thi1 = cb1.ID_cb
    LEFT JOIN HR_LyLich cb2 ON dtp.ID_cb_coi_thi2 = cb2.ID_cb
    WHERE dtm.ID_lop_tc IN (${lopList})
      AND dt.Hoc_ky = @hocKy
      AND (dt.Nam_hoc = @namHoc OR dt.Nam_hoc = @altNamHoc)
      AND ${dotThiFilter}
      AND dtp.Ngay_thi IS NOT NULL
    ORDER BY dtp.Ngay_thi ASC, dtp.Tu_tiet ASC`,
    [
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: cleanNamHoc },
      { name: 'altNamHoc', type: sql.NVarChar(50), value: altNamHoc }
    ],
    { username: 'lecturer-exams-by-lop-tc' }
  );

  let rawExams = res1.recordset || [];

  // Query 2: Fallback qua sinh viên của lớp học phần (STU_DanhSachLopTinChi -> TCT_DotThi_ThiSinh -> TCT_DotThi_Phong)
  // RÀNG BUỘC CHẶT CHẼ: Phòng thi bắt buộc phải thuộc đúng môn học ID_mon của lớp
  if (rawExams.length === 0) {
    const res2 = await safeQuery(pool,
      `SELECT DISTINCT
        ds.ID_lop_tc,
        dtp.ID_dot_thi_phong AS idDotThiPhong,
        dtp.Ngay_thi,
        COALESCE(NULLIF(mtp.Gio_thi, ''), '') AS Gio_thi,
        dtp.Tu_tiet,
        COALESCE(dtp.So_tiet, 2) AS So_tiet,
        COALESCE(dmph.So_phong, dtp.Ten_phong, '') AS Phong,
        COALESCE(dtp.Si_so, 0) AS Si_so,
        COALESCE(dtm.ID_hinh_thuc, 1) AS Hinh_thuc,
        COALESCE(ht.So_phut_thi, 60) AS So_phut_thi,
        ht.Ten_hinh_thuc,
        COALESCE(ts.Lan_thi_diem, dt.Lan_thi, 1) AS Lan_thi,
        dt.Ten_dot,
        cb1.Ho_ten AS CbCoiThi1,
        cb2.Ho_ten AS CbCoiThi2
      FROM STU_DanhSachLopTinChi ds
      JOIN PLAN_LopTinChi_TC ltc ON ds.ID_lop_tc = ltc.ID_lop_tc
      JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
      JOIN TCT_DotThi_ThiSinh ts ON ds.ID_sv = ts.ID_sv
      JOIN TCT_DotThi_Phong dtp ON ts.ID_dot_thi_phong = dtp.ID_dot_thi_phong
      JOIN TCT_DotThi dt ON dtp.ID_dot_thi = dt.ID_dot_thi
      JOIN TCT_DotThi_Mon dtm ON (dt.ID_dot_thi = dtm.ID_dot_thi AND dtm.ID_mon = mtc.ID_mon)
      LEFT JOIN MARK_ToChucThiPhong_TC mtp ON dtp.ID_dot_thi_phong = mtp.ID_dot_thi_phong
      LEFT JOIN dmHinhThucThi ht ON dtm.ID_hinh_thuc = ht.ID_hinh_thuc
      LEFT JOIN dmPhongHoc dmph ON dtp.ID_phong = dmph.ID_phong
      LEFT JOIN HR_LyLich cb1 ON dtp.ID_cb_coi_thi1 = cb1.ID_cb
      LEFT JOIN HR_LyLich cb2 ON dtp.ID_cb_coi_thi2 = cb2.ID_cb
      WHERE ds.ID_lop_tc IN (${lopList})
        AND ISNULL(ds.Huy_dang_ky, 0) = 0
        AND dt.Hoc_ky = @hocKy
        AND (dt.Nam_hoc = @namHoc OR dt.Nam_hoc = @altNamHoc)
        AND ${dotThiFilter}
        AND dtp.Ngay_thi IS NOT NULL
      ORDER BY dtp.Ngay_thi ASC, dtp.Tu_tiet ASC`,
      [
        { name: 'hocKy', type: sql.Int, value: hocKy },
        { name: 'namHoc', type: sql.NVarChar(50), value: cleanNamHoc },
        { name: 'altNamHoc', type: sql.NVarChar(50), value: altNamHoc }
      ],
      { username: 'lecturer-exams-by-students' }
    );
    rawExams = res2.recordset || [];
  }

  // Query 3: Fallback qua phân hệ điểm (STU_DanhSachLopTinChi -> MARK_TochucThiChiTiet_TC -> MARK_TochucThi_TC)
  // RÀNG BUỘC CHẶT CHẼ: Bắt buộc thi.ID_mon = mtc.ID_mon
  if (rawExams.length === 0) {
    const res3 = await safeQuery(pool,
      `SELECT DISTINCT
        ds.ID_lop_tc,
        COALESCE(mtp.ID_dot_thi_phong, dtp.ID_dot_thi_phong) AS idDotThiPhong,
        COALESCE(mtp.Ngay_thi, dtp.Ngay_thi, thi.Ngay_thi) AS Ngay_thi,
        COALESCE(NULLIF(mtp.Gio_thi, ''), NULLIF(thi.Gio_thi, ''), '') AS Gio_thi,
        COALESCE(mtp.Tu_tiet, dtp.Tu_tiet, 1) AS Tu_tiet,
        COALESCE(mtp.So_tiet, dtp.So_tiet, thi.So_tiet, 2) AS So_tiet,
        CASE 
          WHEN dmph.So_phong IS NOT NULL AND mtp.Ten_phong IS NOT NULL AND dmph.So_phong <> mtp.Ten_phong 
          THEN dmph.So_phong + ' (' + mtp.Ten_phong + ')'
          ELSE COALESCE(dmph.So_phong, mtp.Ten_phong, dtp.Ten_phong, ph.So_phong, '')
        END AS Phong,
        COALESCE(mtp.So_sv, dtp.Si_so, 0) AS Si_so,
        COALESCE(thi.Hinh_thuc_thi, 1) AS Hinh_thuc,
        COALESCE(ht.So_phut_thi, 60) AS So_phut_thi,
        ht.Ten_hinh_thuc,
        COALESCE(thi.Lan_thi, 1) AS Lan_thi,
        COALESCE(thi.Dot_thi, 1) AS Ten_dot,
        cb1.Ho_ten AS CbCoiThi1,
        cb2.Ho_ten AS CbCoiThi2
      FROM STU_DanhSachLopTinChi ds
      JOIN PLAN_LopTinChi_TC ltc ON ds.ID_lop_tc = ltc.ID_lop_tc
      JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
      JOIN MARK_TochucThiChiTiet_TC ct ON ds.ID_sv = ct.ID_sv
      JOIN MARK_TochucThi_TC thi ON (ct.ID_thi = thi.ID_thi AND thi.ID_mon = mtc.ID_mon)
      LEFT JOIN MARK_ToChucThiPhong_TC mtp ON ct.ID_phong_thi = mtp.ID_phong_thi
      LEFT JOIN TCT_DotThi_Phong dtp ON COALESCE(mtp.ID_dot_thi_phong, ct.ID_phong_thi) = dtp.ID_dot_thi_phong
      LEFT JOIN dmHinhThucThi ht ON thi.Hinh_thuc_thi = ht.ID_hinh_thuc
      LEFT JOIN dmPhongHoc dmph ON COALESCE(mtp.ID_phong, dtp.ID_phong) = dmph.ID_phong
      LEFT JOIN PLAN_PhongHoc ph ON COALESCE(mtp.ID_phong, ct.ID_phong_thi) = ph.ID_phong
      LEFT JOIN HR_LyLich cb1 ON COALESCE(mtp.ID_cb_coi_thi1, dtp.ID_cb_coi_thi1) = cb1.ID_cb
      LEFT JOIN HR_LyLich cb2 ON COALESCE(mtp.ID_cb_coi_thi2, dtp.ID_cb_coi_thi2) = cb2.ID_cb
      WHERE ds.ID_lop_tc IN (${lopList})
        AND ISNULL(ds.Huy_dang_ky, 0) = 0
        AND thi.Hoc_ky = @hocKy
        AND (thi.Nam_hoc = @namHoc OR thi.Nam_hoc = @altNamHoc)
        AND COALESCE(mtp.Ngay_thi, thi.Ngay_thi, dtp.Ngay_thi) IS NOT NULL
      ORDER BY COALESCE(mtp.Ngay_thi, dtp.Ngay_thi, thi.Ngay_thi) ASC, COALESCE(mtp.Tu_tiet, dtp.Tu_tiet, 1) ASC`,
      [
        { name: 'hocKy', type: sql.Int, value: hocKy },
        { name: 'namHoc', type: sql.NVarChar(50), value: cleanNamHoc },
        { name: 'altNamHoc', type: sql.NVarChar(50), value: altNamHoc }
      ],
      { username: 'lecturer-exams-by-mark' }
    );
    rawExams = res3.recordset || [];
  }

  // 3. Ghép nối chính xác thông tin môn và lớp học phần từ TKB và khử trùng lặp
  const seenKey = new Set();
  const finalExams = [];

  for (const r of rawExams) {
    const cls = classesMap.get(r.ID_lop_tc);
    if (!cls) continue;

    const dedupKey = `${cls.ID_lop_tc}_${r.idDotThiPhong || ''}_${r.Ngay_thi}_${r.Tu_tiet}_${r.Phong}`;
    if (seenKey.has(dedupKey)) continue;
    seenKey.add(dedupKey);

    finalExams.push({
      courseCode: cls.courseCode || '',
      courseName: cls.courseName || '',
      credits: cls.credits || 0,
      ID_lop_tc: cls.ID_lop_tc,
      idDotThiPhong: r.idDotThiPhong || null,
      Ten_lop_hp: cls.Ten_lop_hp || '',
      Ngay_thi: r.Ngay_thi,
      Tu_tiet: r.Tu_tiet,
      So_tiet: r.So_tiet,
      Gio_thi: r.Gio_thi || '',
      Phong: r.Phong,
      Si_so: r.Si_so || 0,
      Hinh_thuc: r.Hinh_thuc || 1,
      So_phut_thi: r.So_phut_thi || 60,
      Ten_hinh_thuc: r.Ten_hinh_thuc || '',
      Lan_thi: r.Lan_thi || 1,
      Ten_dot: r.Ten_dot || '',
      CbCoiThi1: r.CbCoiThi1 || '',
      CbCoiThi2: r.CbCoiThi2 || ''
    });
  }

  return finalExams;
}

/**
 * Lấy điểm của 1 SV trong 1 kỳ
 * Bảng: MARK_Diem_TC → MARK_DiemThi_TC (điểm thi) + MARK_DiemThanhPhan_TC (TP)
 */
async function getStudentGrades(pool, idSv, hocKy, namHoc) {
  const result = await safeQuery(pool,
    `WITH BestExam AS (
      SELECT 
        ID_diem, Diem_thi, TBCMH, Diem_chu, Diem_so, Lan_hoc, Lan_thi,
        ROW_NUMBER() OVER (
          PARTITION BY ID_diem 
          ORDER BY ISNULL(Diem_so, -1) DESC, ISNULL(TBCMH, -1) DESC, ISNULL(Lan_thi, 1) DESC
        ) AS rn
      FROM MARK_DiemThi_TC
    ),
    BestCC AS (
      SELECT ID_diem, Diem AS processGrade,
        ROW_NUMBER() OVER (PARTITION BY ID_diem ORDER BY ISNULL(Diem, -1) DESC) AS rn
      FROM MARK_DiemThanhPhan_TC
      WHERE ID_thanh_phan = 1
    ),
    BestGK AS (
      SELECT ID_diem, Diem AS midtermGrade,
        ROW_NUMBER() OVER (PARTITION BY ID_diem ORDER BY ISNULL(Diem, -1) DESC) AS rn
      FROM MARK_DiemThanhPhan_TC
      WHERE ID_thanh_phan = 2
    )
    SELECT
      mh.Ky_hieu AS courseCode, mh.Ten_mon AS courseName, ISNULL(NULLIF(mh.So_hoc_trinh, 0), mh.So_hoc_trinh_mh) AS credits, mh.So_hoc_trinh,
      mh.ThuocTinhMon, mh.Mon_chung_chi, mh.ID_bm, mh.Tinh_chat_mon,
      cc.processGrade, gk.midtermGrade,
      dt.Diem_thi, dt.TBCMH, dt.Diem_chu, dt.Diem_so AS grade4,
      dt.Lan_hoc, dt.Lan_thi,
      d.Hoc_ky, d.Nam_hoc
    FROM MARK_Diem_TC d
    JOIN dmMonHoc mh ON d.ID_mon = mh.ID_mon
    LEFT JOIN BestExam dt ON dt.ID_diem = d.ID_diem AND dt.rn = 1
    LEFT JOIN BestCC cc ON cc.ID_diem = d.ID_diem AND cc.rn = 1
    LEFT JOIN BestGK gk ON gk.ID_diem = d.ID_diem AND gk.rn = 1
    WHERE d.ID_sv = @idSv
      AND d.Hoc_ky = @hocKy AND d.Nam_hoc = @namHoc
    ORDER BY mh.Ten_mon`,
    [
      { name: 'idSv', type: sql.UniqueIdentifier, value: idSv },
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: namHoc }
    ],
    { username: 'student-grades' }
  );
  return result.recordset;
}

/**
 * Lấy TẤT CẢ điểm của 1 SV (mọi kỳ) — chỉ chạy 1 lần khi sync lịch sử
 */
async function getAllStudentGrades(pool, idSv) {
  const result = await safeQuery(pool,
    `WITH BestExam AS (
      SELECT 
        ID_diem, Diem_thi, TBCMH, Diem_chu, Diem_so, Lan_hoc, Lan_thi,
        ROW_NUMBER() OVER (
          PARTITION BY ID_diem 
          ORDER BY ISNULL(Diem_so, -1) DESC, ISNULL(TBCMH, -1) DESC, ISNULL(Lan_thi, 1) DESC
        ) AS rn
      FROM MARK_DiemThi_TC
    ),
    BestCC AS (
      SELECT ID_diem, Diem AS processGrade,
        ROW_NUMBER() OVER (PARTITION BY ID_diem ORDER BY ISNULL(Diem, -1) DESC) AS rn
      FROM MARK_DiemThanhPhan_TC
      WHERE ID_thanh_phan = 1
    ),
    BestGK AS (
      SELECT ID_diem, Diem AS midtermGrade,
        ROW_NUMBER() OVER (PARTITION BY ID_diem ORDER BY ISNULL(Diem, -1) DESC) AS rn
      FROM MARK_DiemThanhPhan_TC
      WHERE ID_thanh_phan = 2
    )
    SELECT
      mh.Ky_hieu AS courseCode, mh.Ten_mon AS courseName, ISNULL(NULLIF(mh.So_hoc_trinh, 0), mh.So_hoc_trinh_mh) AS credits, mh.So_hoc_trinh,
      mh.ThuocTinhMon, mh.Mon_chung_chi, mh.ID_bm, mh.Tinh_chat_mon,
      cc.processGrade, gk.midtermGrade,
      dt.Diem_thi, dt.TBCMH, dt.Diem_chu, dt.Diem_so AS grade4,
      dt.Lan_hoc, dt.Lan_thi,
      d.Hoc_ky, d.Nam_hoc
    FROM MARK_Diem_TC d
    JOIN dmMonHoc mh ON d.ID_mon = mh.ID_mon
    LEFT JOIN BestExam dt ON dt.ID_diem = d.ID_diem AND dt.rn = 1
    LEFT JOIN BestCC cc ON cc.ID_diem = d.ID_diem AND cc.rn = 1
    LEFT JOIN BestGK gk ON gk.ID_diem = d.ID_diem AND gk.rn = 1
    WHERE d.ID_sv = @idSv
    ORDER BY d.Nam_hoc, d.Hoc_ky, mh.Ten_mon`,
    [{ name: 'idSv', type: sql.UniqueIdentifier, value: idSv }],
    { username: 'student-grades-all' }
  );
  return result.recordset;
}

/**
 * Lấy học phí của 1 SV trong 1 kỳ
 * Bảng: ACC_BienLaiThu (có Hoc_ky, Nam_hoc trực tiếp, dùng So_tien)
 */
async function getStudentFinance(pool, idSv, hocKy, namHoc) {
  const result = await safeQuery(pool,
    `SELECT
      bl.ID_bien_lai, bl.So_phieu, bl.Ngay_thu, bl.So_tien,
      bl.Hoc_ky, bl.Nam_hoc, bl.Lan_thu, bl.Ghi_chu, bl.Thu_chi, bl.Noi_dung
    FROM ACC_BienLaiThu bl
    WHERE bl.ID_sv = @idSv
      AND bl.Hoc_ky = @hocKy AND bl.Nam_hoc = @namHoc
      AND ISNULL(bl.Huy_phieu, 0) = 0
      AND bl.So_tien > 0
    ORDER BY bl.Ngay_thu DESC`,
    [
      { name: 'idSv', type: sql.UniqueIdentifier, value: idSv },
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: namHoc }
    ],
    { username: 'student-finance' }
  );
  return result.recordset;
}

/**
 * Lấy TẤT CẢ học phí của 1 SV — chỉ chạy 1 lần
 */
async function getAllStudentFinance(pool, idSv) {
  const result = await safeQuery(pool,
    `SELECT
      bl.ID_bien_lai, bl.So_phieu, bl.Ngay_thu, bl.So_tien,
      bl.Hoc_ky, bl.Nam_hoc, bl.Lan_thu, bl.Ghi_chu, bl.Thu_chi, bl.Noi_dung
    FROM ACC_BienLaiThu bl
    WHERE bl.ID_sv = @idSv
      AND ISNULL(bl.Huy_phieu, 0) = 0
    ORDER BY bl.Nam_hoc, bl.Hoc_ky, bl.Ngay_thu DESC`,
    [{ name: 'idSv', type: sql.UniqueIdentifier, value: idSv }],
    { username: 'student-finance-all' }
  );
  return result.recordset;
}

/**
 * Lấy danh sách miễn giảm học phí của 1 SV (ACC_DanhSachMienGiamHocPhi)
 * @param {{strict?: boolean}} [opts] strict=true: ném lỗi thay vì trả [] (dùng cho đọc trực tiếp học phí)
 */
async function getStudentExemptions(pool, idSv, { strict = false } = {}) {
  try {
    const result = await safeQuery(pool,
      `SELECT Hoc_ky, Nam_hoc, Phan_tram, So_tien_MG
       FROM ACC_DanhSachMienGiamHocPhi
       WHERE ID_sv = @idSv`,
      [{ name: 'idSv', type: sql.UniqueIdentifier, value: idSv }],
      { username: 'student-exemptions' }
    );
    return result.recordset;
  } catch (e) {
    if (strict) throw e;
    return [];
  }
}

/**
 * Lấy tổng hợp công nợ học phí theo kỳ của 1 SV (ACC_TongHopCongNoHocPhiTheoKy)
 * @param {{strict?: boolean}} [opts] strict=true: ném lỗi thay vì trả []
 */
async function getStudentFinanceSummaryByTerm(pool, idSv, { strict = false } = {}) {
  try {
    const result = await safeQuery(pool,
      `SELECT Hoc_ky, Nam_hoc, So_tien_phai_nop, So_tien_mien_giam, So_tien_nop, So_tien_da_nop, So_tien_tra_lai, Thieu_thua
       FROM ACC_TongHopCongNoHocPhiTheoKy
       WHERE ID_sv = @idSv`,
      [{ name: 'idSv', type: sql.UniqueIdentifier, value: idSv }],
      { username: 'student-finance-summary-terms' }
    );
    return result.recordset;
  } catch (e) {
    if (strict) throw e;
    return [];
  }
}

/**
 * Chuẩn hóa số dư NamViet / TUAF:
 * - Trong CSDL NamViet/TUAF: Số Âm (-) là THỪA TIỀN, Số Dương (+) là THIẾU TIỀN (NỢ)
 * - Tách thành debtAmount (>= 0) và surplusAmount (>= 0) để không bao giờ xuất hiện số âm ra bên ngoài
 */
function parseNamVietBalance(rawThieuThua) {
  const value = Number(rawThieuThua) || 0;
  const isDebt = value > 0;
  const isSurplus = value < 0;
  const isSettled = value === 0;
  const debtAmount = isDebt ? value : 0;
  const surplusAmount = isSurplus ? Math.abs(value) : 0;
  const status = isDebt ? 'debt' : (isSurplus ? 'surplus' : 'completed');
  const statusText = isDebt 
    ? `Còn nợ ${debtAmount.toLocaleString('vi-VN')}đ` 
    : (isSurplus ? `Đang nộp thừa ${surplusAmount.toLocaleString('vi-VN')}đ` : 'Đã nộp đủ');

  return {
    rawBalance: value,
    isDebt,
    isSurplus,
    isSettled,
    debtAmount,
    surplusAmount,
    status,
    statusText
  };
}

/**
 * Lấy tổng hợp công nợ lũy kế toàn khóa của 1 SV (ACC_TongHopCongNoHocPhi)
 */
async function getStudentCumulativeFinance(pool, idSv) {
  try {
    const result = await safeQuery(pool,
      `SELECT TOP 1
        So_tien_phai_nop AS totalTuition,
        So_tien_mien_giam AS discountTuition,
        So_tien_nop AS mustPayTuition,
        So_tien_da_nop AS paidTuition,
        So_tien_tra_lai AS refundTuition,
        Thieu_thua AS balance,
        Ngay_tong_hop AS updatedDate
       FROM ACC_TongHopCongNoHocPhi
       WHERE ID_sv = @idSv`,
      [{ name: 'idSv', type: sql.UniqueIdentifier, value: idSv }],
      { username: 'student-finance-cumulative' }
    );
    const row = result.recordset[0];
    if (!row) return null;

    const normalized = parseNamVietBalance(row.balance);
    return {
      ...row,
      ...normalized
    };
  } catch (e) {
    return null;
  }
}

/**
 * Lấy chi tiết công nợ học phí các kỳ theo chuẩn phần mềm Nam Việt (ACC_TongHopHocPhiSinhVien_HienThi)
 * @param {{strict?: boolean}} [opts] strict=true: ném lỗi thay vì trả []
 */
async function getStudentNamVietFinance(pool, idSv, { strict = false } = {}) {
  try {
    const result = await pool.request()
      .input('ID_sv', sql.UniqueIdentifier, idSv)
      .execute('ACC_TongHopHocPhiSinhVien_HienThi');
    return result.recordset || [];
  } catch (e) {
    if (strict) throw e;
    return [];
  }
}

/**
 * Lấy danh sách thông báo / tin tức chính thức từ Nhà trường (tblNews)
 */
async function getSchoolNews(pool, role = 'student') {
  const isLecturer = role === 'lecturer';
  const roleFilter = isLecturer ? 'GiaoVien = 1' : 'SinhVien = 1';

  const result = await safeQuery(pool,
    `SELECT TOP 100
      ID AS newsId, Tieu_de AS title, Mieu_ta AS summary, Noi_dung AS content,
      ImageUrl AS imageUrl, PostDate AS postDate, SinhVien AS targetStudent,
      GiaoVien AS targetLecturer, ISNULL(Chuyen_muc, 1) AS category
     FROM tblNews
     WHERE Trang_thai = 1 AND ${roleFilter}
     ORDER BY PostDate DESC`,
    [],
    { username: 'school-news' }
  );

  return result.recordset;
}

/**
 * Lấy điểm rèn luyện của 1 SV trong 1 kỳ
 * Bảng: STU_DiemRenLuyen (cột Diem, ID_loai_rl)
 */
async function getStudentDRL(pool, idSv, hocKy, namHoc) {
  const result = await safeQuery(pool,
    `SELECT Diem, Hoc_ky, Nam_hoc, ID_loai_rl
     FROM STU_DiemRenLuyen
     WHERE ID_sv = @idSv AND Hoc_ky = @hocKy AND Nam_hoc = @namHoc`,
    [
      { name: 'idSv', type: sql.UniqueIdentifier, value: idSv },
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: namHoc }
    ],
    { username: 'student-drl' }
  );
  // Tổng điểm rèn luyện = sum of all Diem entries
  if (result.recordset.length === 0) return null;
  const totalDiem = result.recordset.reduce((sum, r) => sum + (r.Diem || 0), 0);
  return { Diem: totalDiem, Hoc_ky: hocKy, Nam_hoc: namHoc };
}

/**
 * Lấy khung CTĐT chính xác theo Hệ đào tạo, Ngành, Khóa và Lớp của SV
 * - Ưu tiên ID_dt của riêng SV (STU_DanhSach.ID_dt_sv), fallback sang ID_dt của Lớp (STU_Lop.ID_dt)
 * - Lấy ĐẦY ĐỦ các môn được phân vào các học kỳ từ Kỳ 1 đến học kỳ có môn tốt nghiệp (8, 9, 10+ kỳ — không cắt cứng ở kỳ 8)
 * - Nếu chương trình (VD: một số lớp ĐTTX) chưa gán Ky_thu >= 1 cho môn nào thì trả về toàn bộ môn của khung đó để không bị rỗng
 */
async function getStudentCurriculum(pool, idSv) {
  try {
    const result = await safeQuery(pool,
      `SELECT
        ctd.ID_dt AS idDt,
        ctd.Ky_thu AS semester,
        ISNULL(ctd.So_hoc_trinh, 0) AS credits,
        ISNULL(ctd.Ly_thuyet, 0) AS theoryHours,
        ISNULL(ctd.Thuc_hanh, 0) AS practiceHours,
        ISNULL(ctd.Tu_chon, 0) AS isElective,
        ISNULL(ctd.Nhom_tu_chon, 0) AS electiveGroup,
        ISNULL(ctd.Kien_thuc, 0) AS kienThucId,
        ISNULL(ctd.Khong_tinh_TBCHT, 0) AS notCountedGpa,
        ISNULL(ctd.Mon_tot_nghiep, 0) AS isGraduationCourse,
        ISNULL(ctd.Mon_khoa_luan, 0) AS isThesisCourse,
        kt.Ten_kien_thuc AS knowledgeBlockName,
        mh.Ky_hieu AS courseCode,
        mh.Ten_mon AS courseName
      FROM (
        SELECT TOP 1
          ds.ID_sv,
          COALESCE(NULLIF(ds.ID_dt_sv, 0), l.ID_dt) AS ResolvedIdDt
        FROM STU_DanhSach ds
        JOIN STU_Lop l ON ds.ID_lop = l.ID_lop
        WHERE ds.ID_sv = @idSv
        ORDER BY CASE WHEN ISNULL(ds.Trang_thai, 0) = 0 THEN 0 ELSE 1 END, ds.ID_lop DESC
      ) sv_dt
      JOIN PLAN_ChuongTrinhDaoTaoChiTiet ctd ON sv_dt.ResolvedIdDt = ctd.ID_dt
      JOIN dmMonHoc mh ON ctd.ID_mon = mh.ID_mon
      LEFT JOIN PLAN_ChuongTrinhDaoTaoKienThuc kt ON ctd.Kien_thuc = kt.ID_kien_thuc
      ORDER BY ctd.Ky_thu, ctd.STT_mon, mh.Ten_mon`,
      [{ name: 'idSv', type: sql.NVarChar(100), value: String(idSv) }],
      { username: 'student-curriculum' }
    );
    const allRows = (result.recordset || []).map((r) => ({
      ...r,
      courseCode: String(r.courseCode || '').trim(),
      courseName: String(r.courseName || '').trim(),
      courseNameEn: String(r.courseNameEn || '').trim(),
      knowledgeBlock: String(r.knowledgeBlockName || '').trim() || 'Kiến thức giáo dục chuyên nghiệp',
      semester: Number(r.semester) || 0,
      credits: Number(r.credits) || 0,
      theoryHours: Number(r.theoryHours) || 0,
      practiceHours: Number(r.practiceHours) || 0,
      isElective: Boolean(r.isElective),
      kienThucId: Number(r.kienThucId) || 0,
      isGraduationCourse: Boolean(r.isGraduationCourse) || Boolean(r.isThesisCourse)
    }));

    // Chỉ lấy các môn đã phân vào các kỳ học từ Kỳ 1 trở đi (tới kỳ môn tốt nghiệp)
    // Nếu cả khung chưa phân kỳ nào (VD một số lớp ĐTTX toàn bộ Ky_thu = 0) thì giữ lại toàn bộ để không trống màn hình
    const scheduledRows = allRows.filter((r) => r.semester >= 1);
    return scheduledRows.length > 0 ? scheduledRows : allRows;
  } catch (e) {
    console.error('❌ [tuafQueries] getStudentCurriculum error:', e.message);
    return [];
  }
}

/**
 * Lấy lịch dạy của GV trong 1 kỳ
 * Bảng: PLAN_SukiensTinChi_TC (thay cho PLAN_BoTri)
 */
async function getLecturerSchedule(pool, idCb, hocKy, namHoc, heDaoTao = 'DHCQ') {
  const kyDangKys = await findAllKyDangKy(pool, hocKy, namHoc, heDaoTao);
  if (kyDangKys.length === 0) return [];
  const kyList = kyDangKys.join(',');

  const result = await safeQuery(pool,
    `SELECT
      sk.Thu, sk.Tiet, sk.So_tiet, sk.Tu_ngay, sk.Den_ngay, sk.Tu_tuan, sk.Den_tuan,
      mh.Ky_hieu AS courseCode, mh.Ten_mon AS courseName,
      mtc.So_tin_chi AS credits,
      mtc.ID_mon,
      COALESCE(
        CASE
          WHEN nha.Ten_nha IS NOT NULL AND nha.Ten_nha NOT LIKE '%Nông Lâm%'
            THEN ph.So_phong + ' (' + nha.Ten_nha + ')'
          ELSE ph.So_phong
        END,
        ph.So_phong,
        ''
      ) AS Phong,
      ltc.ID_lop_tc, ltc.Ten_lop_hp
    FROM PLAN_SukiensTinChi_TC sk
    JOIN PLAN_LopTinChi_TC ltc ON sk.ID_lop_tc = ltc.ID_lop_tc
    JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
    JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
    LEFT JOIN dmPhongHoc ph ON sk.ID_phong = ph.ID_phong
    LEFT JOIN dmToaNha nha ON ph.ID_nha = nha.ID_nha
    WHERE COALESCE(sk.ID_cb, ltc.ID_cb) = @idCb
      AND ISNULL(ltc.Huy_lop, 0) = 0
      AND mtc.Ky_dang_ky IN (${kyList})
    ORDER BY sk.Thu, sk.Tiet`,
    [
      { name: 'idCb', type: sql.NVarChar(50), value: String(idCb) }
    ],
    { username: 'lecturer-schedule' }
  );
  return result.recordset;
}

/**
 * Lấy thông tin định mức số tiết học phần của 1 lớp tín chỉ (dùng tính ngưỡng điểm danh 20% & xuất Excel)
 */
async function getClassCourseMetadata(pool, idLopTc) {
  try {
    const parsedId = parseInt(idLopTc, 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) return null;
    const result = await safeQuery(pool,
      `SELECT TOP 1
        ltc.ID_lop_tc AS idLopTc,
        ltc.Ten_lop_hp AS classCode,
        mh.Ky_hieu AS courseCode,
        mh.Ten_mon AS courseName,
        ISNULL(mtc.So_tin_chi, 0) AS credits,
        ISNULL(mtc.Ly_thuyet, 0) AS theoryPeriods,
        ISNULL(mtc.Thuc_hanh, 0) AS practicePeriods,
        ISNULL(mtc.Bai_tap, 0) AS exercisePeriods
      FROM PLAN_LopTinChi_TC ltc
      JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
      JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
      WHERE ltc.ID_lop_tc = @idLopTc`,
      [{ name: 'idLopTc', type: sql.Int, value: parsedId }],
      { username: 'class-course-metadata' }
    );
    const r = result.recordset?.[0];
    if (!r) return null;
    return {
      idLopTc: Number(r.idLopTc),
      classCode: String(r.classCode || '').trim(),
      courseCode: String(r.courseCode || '').trim(),
      courseName: String(r.courseName || '').trim(),
      credits: Number(r.credits) || 0,
      theoryPeriods: Number(r.theoryPeriods) || 0,
      practicePeriods: Number(r.practicePeriods) || 0,
      exercisePeriods: Number(r.exercisePeriods) || 0
    };
  } catch (e) {
    console.warn('⚠️ [tuafQueries] getClassCourseMetadata error:', e.message);
    return null;
  }
}

/**
 * Lấy danh sách sinh viên đăng ký một lớp tín chỉ (cho Giảng viên học phần điểm danh)
 */
async function getClassStudents(pool, idLopTc) {
  const result = await safeQuery(pool,
    `SELECT
      sv.ID_sv,
      sv.Ma_sv AS studentCode,
      sv.Ho_ten AS studentName,
      COALESCE(l.Ten_lop, l.Ma_lop, sv.Lop, '') AS studentClass,
      l.ID_lop AS idHomeroomLop,
      sv.Ngay_sinh AS dob,
      sv.EmailTruong AS email
    FROM STU_DanhSachLopTinChi ds
    JOIN STU_HoSoSinhVien sv ON ds.ID_sv = sv.ID_sv
    LEFT JOIN (
      SELECT dsl.ID_sv, MAX(dsl.ID_lop) AS ID_lop
      FROM STU_DanhSach dsl
      WHERE ISNULL(dsl.Trang_thai, 0) = 0
      GROUP BY dsl.ID_sv
    ) dsl ON sv.ID_sv = dsl.ID_sv
    LEFT JOIN STU_Lop l ON dsl.ID_lop = l.ID_lop
    WHERE ds.ID_lop_tc = @idLopTc
      AND ISNULL(ds.Huy_dang_ky, 0) = 0
    ORDER BY l.Ten_lop, sv.Ma_sv, sv.Ho_ten`,
    [{ name: 'idLopTc', type: sql.Int, value: idLopTc }],
    { username: 'lecturer-class-students' }
  );
  return (result.recordset || []).map(r => ({
    ...r,
    studentClass: (r.studentClass || '').trim(),
    studentName: (r.studentName || '').trim(),
    studentCode: (r.studentCode || '').trim()
  }));
}

/**
 * Lấy danh sách thí sinh trong một phòng thi cụ thể (theo ID_dot_thi_phong hoặc ID_phong_thi)
 * Kèm SBD, Mã SV, Họ tên, Lớp sinh hoạt, Ngày sinh, Ghi chú.
 * Tự động fallback sang MARK_TochucThiChiTiet_TC và danh sách lớp học phần nếu TCT_DotThi_ThiSinh trống.
 */
async function getExamRoomCandidates(pool, idDotThiPhong, idPhongThi = null) {
  const pDotThiPhong = parseInt(idDotThiPhong, 10);
  const pPhongThi = parseInt(idPhongThi || idDotThiPhong, 10);

  const normalizeRows = (rows) => (rows || []).map((r, idx) => ({
    sbd: (r.sbd || String(idx + 1).padStart(2, '0')).trim(),
    studentCode: (r.studentCode || '').trim(),
    studentName: (r.studentName || '').trim(),
    studentClass: (r.studentClass || '').trim(),
    dob: r.dob || null,
    note: (r.note || '').trim() || null
  }));

  // 1. Ưu tiên đọc từ TCT_DotThi_ThiSinh
  if (!isNaN(pDotThiPhong) && pDotThiPhong > 0) {
    try {
      const result = await safeQuery(pool,
        `SELECT
          ts.SBD AS sbd,
          ts.Ghi_chu AS note,
          sv.ID_sv AS idSv,
          sv.Ma_sv AS studentCode,
          sv.Ho_ten AS studentName,
          COALESCE(l.Ten_lop, l.Ma_lop, sv.Lop, '') AS studentClass,
          sv.Ngay_sinh AS dob
        FROM TCT_DotThi_ThiSinh ts
        JOIN STU_HoSoSinhVien sv ON ts.ID_sv = sv.ID_sv
        LEFT JOIN (
          SELECT dsl.ID_sv, MAX(dsl.ID_lop) AS ID_lop
          FROM STU_DanhSach dsl
          WHERE ISNULL(dsl.Trang_thai, 0) = 0
          GROUP BY dsl.ID_sv
        ) dsl ON sv.ID_sv = dsl.ID_sv
        LEFT JOIN STU_Lop l ON dsl.ID_lop = l.ID_lop
        WHERE ts.ID_dot_thi_phong = @idDotThiPhong
        ORDER BY ts.SBD ASC, sv.Ho_ten ASC`,
        [{ name: 'idDotThiPhong', type: sql.Int, value: pDotThiPhong }],
        { username: 'exam-room-candidates' }
      );
      if (result.recordset && result.recordset.length > 0) {
        return normalizeRows(result.recordset);
      }
    } catch (err) {
      console.warn('⚠️ [tuafQueries] getExamRoomCandidates step 1 warning:', err.message);
    }
  }

  // 2. Fallback sang MARK_TochucThiChiTiet_TC (theo ID_phong_thi hoặc nối qua MARK_ToChucThiPhong_TC)
  if (!isNaN(pPhongThi) && pPhongThi > 0) {
    try {
      const markRes = await safeQuery(pool,
        `SELECT
          ct.So_bao_danh AS sbd,
          ct.Ghi_chu AS note,
          sv.ID_sv AS idSv,
          sv.Ma_sv AS studentCode,
          sv.Ho_ten AS studentName,
          COALESCE(l.Ten_lop, l.Ma_lop, sv.Lop, '') AS studentClass,
          sv.Ngay_sinh AS dob
        FROM MARK_TochucThiChiTiet_TC ct
        LEFT JOIN MARK_ToChucThiPhong_TC mtp ON ct.ID_phong_thi = mtp.ID_phong_thi
        JOIN STU_HoSoSinhVien sv ON ct.ID_sv = sv.ID_sv
        LEFT JOIN (
          SELECT dsl.ID_sv, MAX(dsl.ID_lop) AS ID_lop
          FROM STU_DanhSach dsl
          WHERE ISNULL(dsl.Trang_thai, 0) = 0
          GROUP BY dsl.ID_sv
        ) dsl ON sv.ID_sv = dsl.ID_sv
        LEFT JOIN STU_Lop l ON dsl.ID_lop = l.ID_lop
        WHERE ct.ID_phong_thi = @pPhongThi
           OR mtp.ID_dot_thi_phong = @pDotThiPhong
        ORDER BY ct.So_bao_danh ASC, sv.Ho_ten ASC`,
        [
          { name: 'pPhongThi', type: sql.Int, value: pPhongThi },
          { name: 'pDotThiPhong', type: sql.Int, value: !isNaN(pDotThiPhong) ? pDotThiPhong : pPhongThi }
        ],
        { username: 'exam-room-candidates-mark-fallback' }
      );
      if (markRes.recordset && markRes.recordset.length > 0) {
        return normalizeRows(markRes.recordset);
      }
    } catch (err) {
      console.warn('⚠️ [tuafQueries] getExamRoomCandidates step 2 warning:', err.message);
    }
  }

  // 3. Fallback sang danh sách lớp tín chỉ gắn với phòng thi (ID_lop_tcs trong TCT_DotThi_Phong)
  if (!isNaN(pDotThiPhong) && pDotThiPhong > 0) {
    try {
      const roomRes = await safeQuery(pool,
        `SELECT ID_lop_tcs FROM TCT_DotThi_Phong WHERE ID_dot_thi_phong = @idDotThiPhong`,
        [{ name: 'idDotThiPhong', type: sql.Int, value: pDotThiPhong }],
        { username: 'exam-room-candidates-loptcs' }
      );
      if (roomRes.recordset && roomRes.recordset.length > 0) {
        const lopTcsStr = roomRes.recordset[0].ID_lop_tcs || '';
        const lopIds = lopTcsStr.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n) && n > 0);
        if (lopIds.length > 0) {
          const allStudents = [];
          const seenCodes = new Set();
          for (const lId of lopIds) {
            const clsStudents = await getClassStudents(pool, lId);
            for (const st of clsStudents) {
              if (st.studentCode && !seenCodes.has(st.studentCode)) {
                seenCodes.add(st.studentCode);
                allStudents.push({
                  sbd: String(allStudents.length + 1).padStart(2, '0'),
                  studentCode: st.studentCode,
                  studentName: st.studentName,
                  studentClass: st.studentClass,
                  dob: st.dob || null,
                  note: null
                });
              }
            }
          }
          if (allStudents.length > 0) return allStudents;
        }
      }
    } catch (err) {
      console.warn('⚠️ [tuafQueries] getExamRoomCandidates step 3 warning:', err.message);
    }
  }

  return [];
}

/**
 * Kiểm tra xem giảng viên có được phép xem danh sách ca thi / phòng thi không
 * (Có quyền nếu dạy lớp tín chỉ HOẶC làm cán bộ coi thi của phòng)
 */
async function isAuthorizedForExamRoom(pool, idCb, idDotThiPhong = null, idLopTc = null) {
  if (!idCb) return false;
  const pLopTc = parseInt(idLopTc, 10);
  if (!isNaN(pLopTc) && pLopTc > 0) {
    if (await isTeachingClass(pool, idCb, pLopTc)) return true;
  }
  const pDotThiPhong = parseInt(idDotThiPhong, 10);
  if (!isNaN(pDotThiPhong) && pDotThiPhong > 0) {
    const res = await safeQuery(pool,
      `SELECT TOP 1 1 AS ok
       FROM TCT_DotThi_Phong dtp
       LEFT JOIN MARK_ToChucThiPhong_TC mtp ON dtp.ID_dot_thi_phong = mtp.ID_dot_thi_phong
       WHERE dtp.ID_dot_thi_phong = @idDotThiPhong
         AND (
           dtp.ID_cb_coi_thi1 = @idCb OR dtp.ID_cb_coi_thi2 = @idCb OR dtp.ID_cb_ho_tro = @idCb
           OR mtp.ID_cb_coi_thi1 = @idCb OR mtp.ID_cb_coi_thi2 = @idCb OR mtp.ID_cb_ho_tro = @idCb
         )`,
      [
        { name: 'idDotThiPhong', type: sql.Int, value: pDotThiPhong },
        { name: 'idCb', type: sql.NVarChar(50), value: String(idCb) }
      ],
      { username: 'exam-room-auth' }
    );
    if (res.recordset && res.recordset.length > 0) return true;

    // Kiểm tra các lớp tín chỉ được gán trong phòng thi đó
    const roomRes = await safeQuery(pool,
      `SELECT ID_lop_tcs FROM TCT_DotThi_Phong WHERE ID_dot_thi_phong = @idDotThiPhong`,
      [{ name: 'idDotThiPhong', type: sql.Int, value: pDotThiPhong }],
      { username: 'exam-room-loptcs' }
    );
    if (roomRes.recordset && roomRes.recordset.length > 0) {
      const lopTcsStr = roomRes.recordset[0].ID_lop_tcs || '';
      const lopIds = lopTcsStr.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n) && n > 0);
      for (const lId of lopIds) {
        if (await isTeachingClass(pool, idCb, lId)) return true;
      }
    }
  }
  return false;
}

// ═══════════════════════════════════════
// GVCN — NGUỒN CHÍNH THỨC: STU_Lop.ID_cb
// Phần mềm ESS của trường cấp nhóm quyền "GVCN" theo đúng cột này
// (thủ tục STU_Lop_CapNhatTuDongQuyenGVCN; gỡ GVCN = STU_Lop_XoaGVCN đặt ID_cb = NULL).
// STU_GiaoVienChuNghiem chỉ là sổ ghi phân công theo năm → KHÔNG dùng để cấp quyền.
// "Năm hiện tại" = GVCN hiện tại của lớp còn sinh viên đang học (Trang_thai = 0).
// ═══════════════════════════════════════

const HOMEROOM_SCOPE_SQL = `
  l.ID_cb = @idCb
  AND EXISTS (SELECT 1 FROM STU_DanhSach dsa WHERE dsa.ID_lop = l.ID_lop AND dsa.Trang_thai = 0)`;

/**
 * Lấy danh sách lớp mà Giảng viên đang là GVCN (STU_Lop.ID_cb), chỉ lớp còn SV đang học.
 * Tham số namHoc giữ lại cho tương thích chữ ký cũ, không còn dùng.
 */
async function getHomeroomClasses(pool, idCb, namHoc) { // eslint-disable-line no-unused-vars
  if (!idCb) return [];
  const query = `
    SELECT
      l.ID_lop AS idLop,
      COALESCE(l.Ma_lop, '') AS classCode,
      COALESCE(l.Ten_lop, '') AS className,
      l.Khoa_hoc AS cohort,
      l.Nien_khoa AS schoolYearRange,
      (SELECT TOP 1 REPLACE(g.Nam_hoc, ' ', '') FROM STU_GiaoVienChuNghiem g
        WHERE g.ID_lop = l.ID_lop AND g.Id_cb = l.ID_cb
        ORDER BY REPLACE(g.Nam_hoc, ' ', '') DESC) AS schoolYear,
      COALESCE(s.totalStudents, 0) AS studentCount,
      COALESCE(s.totalStudents, 0) AS totalStudents,
      COALESCE(s.activeStudents, 0) AS activeStudents,
      COALESCE(s.leaveStudents, 0) AS leaveStudents,
      COALESCE(s.reservedStudents, 0) AS reservedStudents,
      COALESCE(s.suspendedStudents, 0) AS suspendedStudents,
      COALESCE(s.graduatedStudents, 0) AS graduatedStudents
    FROM STU_Lop l
    OUTER APPLY (
      SELECT
        COUNT(ds.ID_sv) AS totalStudents,
        SUM(CASE WHEN ds.Trang_thai = 0 THEN 1 ELSE 0 END) AS activeStudents,
        SUM(CASE WHEN ds.Trang_thai = 2 THEN 1 ELSE 0 END) AS leaveStudents,
        SUM(CASE WHEN ds.Trang_thai = 1 THEN 1 ELSE 0 END) AS reservedStudents,
        SUM(CASE WHEN ds.Trang_thai = 3 THEN 1 ELSE 0 END) AS suspendedStudents,
        SUM(CASE WHEN ds.Trang_thai = 4 THEN 1 ELSE 0 END) AS graduatedStudents
      FROM STU_DanhSach ds
      JOIN STU_HoSoSinhVien sv ON ds.ID_sv = sv.ID_sv
      WHERE ds.ID_lop = l.ID_lop
    ) s
    WHERE ${HOMEROOM_SCOPE_SQL}
    ORDER BY l.Khoa_hoc DESC, l.Ten_lop ASC
  `;
  const inputs = [{ name: 'idCb', type: sql.NVarChar(50), value: String(idCb) }];
  const result = await safeQuery(pool, query, inputs, { username: 'homeroom-classes' });
  return result.recordset;
}

/**
 * Giảng viên idCb có đang là GVCN của lớp idLop không (cùng điều kiện với getHomeroomClasses).
 */
async function isHomeroomOf(pool, idCb, idLop) {
  if (!idCb || !Number.isInteger(idLop) || idLop <= 0) return false;
  const result = await safeQuery(pool,
    `SELECT TOP 1 1 AS ok FROM STU_Lop l WHERE l.ID_lop = @idLop AND ${HOMEROOM_SCOPE_SQL}`,
    [
      { name: 'idLop', type: sql.Int, value: idLop },
      { name: 'idCb', type: sql.NVarChar(50), value: String(idCb) }
    ],
    { username: 'homeroom-access' }
  );
  return result.recordset.length > 0;
}

/**
 * Giảng viên idCb có được phân công dạy lớp tín chỉ idLopTc không
 * (cùng điều kiện với getLecturerSchedule: COALESCE(sk.ID_cb, ltc.ID_cb)).
 */
async function isTeachingClass(pool, idCb, idLopTc) {
  if (!idCb || !Number.isInteger(idLopTc) || idLopTc <= 0) return false;
  const result = await safeQuery(pool,
    `SELECT TOP 1 1 AS ok
     FROM PLAN_LopTinChi_TC ltc
     WHERE ltc.ID_lop_tc = @idLopTc
       AND ISNULL(ltc.Huy_lop, 0) = 0
       AND EXISTS (
         SELECT 1 FROM PLAN_SukiensTinChi_TC sk
         WHERE sk.ID_lop_tc = ltc.ID_lop_tc AND COALESCE(sk.ID_cb, ltc.ID_cb) = @idCb
       )`,
    [
      { name: 'idLopTc', type: sql.Int, value: idLopTc },
      { name: 'idCb', type: sql.NVarChar(50), value: String(idCb) }
    ],
    { username: 'teaching-access' }
  );
  return result.recordset.length > 0;
}

/**
 * Theo dõi đăng ký học của sinh viên lớp chủ nhiệm
 * - Đếm số tín chỉ đăng ký
 * - Kiểm tra thiếu môn so với kế hoạch mở TKB cho lớp
 * - Phân loại môn học lại / cải thiện
 * - Hiển thị trạng thái học tập chi tiết (Đang học, Thôi học, Bảo lưu...)
 */
async function getHomeroomStudentsRegistration(pool, idLop, hocKy, namHoc) {
  // 1. Lấy thông tin lớp
  const classRes = await safeQuery(pool,
    `SELECT ID_lop, Ma_lop, Ten_lop, Khoa_hoc FROM STU_Lop WHERE ID_lop = @idLop`,
    [{ name: 'idLop', type: sql.Int, value: idLop }],
    { username: 'homeroom-class-info' }
  );
  if (classRes.recordset.length === 0) return { className: '', classCode: '', students: [], plannedCourses: [] };

  const classInfo = classRes.recordset[0];
  const className = classInfo.Ten_lop || '';
  const classCode = classInfo.Ma_lop || '';

  // 2. Tìm tất cả kỳ đăng ký
  const kyDangKys = await findAllKyDangKy(pool, hocKy, namHoc);
  if (kyDangKys.length === 0) return { className, classCode, students: [], plannedCourses: [] };
  const kyList = kyDangKys.join(',');

  // 3. Lấy danh sách môn kế hoạch cho lớp trong kỳ này
  const plannedCoursesRes = await safeQuery(pool,
    `SELECT DISTINCT
      mh.ID_mon AS courseId,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName,
      mtc.So_tin_chi AS credits
    FROM PLAN_LopTinChi_TC ltc
    JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
    JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
    WHERE mtc.Ky_dang_ky IN (${kyList})
      AND ISNULL(ltc.Huy_lop, 0) = 0
      AND (
        (@className != '' AND ltc.Ten_lop_hp LIKE '%' + @className + '%') OR
        (@classCode != '' AND ltc.Ten_lop_hp LIKE '%' + @classCode + '%')
      )`,
    [
      { name: 'className', type: sql.NVarChar(100), value: className },
      { name: 'classCode', type: sql.NVarChar(50), value: classCode }
    ],
    { username: 'homeroom-planned-courses' }
  );
  const plannedCourses = plannedCoursesRes.recordset;

  // 4. Lấy danh sách SV của lớp từ STU_DanhSach (kèm trạng thái học tập)
  const studentsRes = await safeQuery(pool,
    `SELECT
      sv.ID_sv,
      sv.Ma_sv AS studentCode,
      sv.Ho_ten AS studentName,
      @className AS studentClass,
      ds.Trang_thai AS statusId,
      COALESCE(tt.Trang_thai, 'Chưa rõ') AS statusName,
      ds.Active AS isActive,
      ds.Da_tot_nghiep AS isGraduated,
      sv.Dienthoai_canhan AS phone,
      COALESCE(sv.EmailTruong, sv.Email, '') AS email
    FROM STU_DanhSach ds
    JOIN STU_HoSoSinhVien sv ON ds.ID_sv = sv.ID_sv
    LEFT JOIN dmTrangThaiHoc tt ON ds.Trang_thai = tt.ID_tt
    WHERE ds.ID_lop = @idLop
    ORDER BY ds.Trang_thai ASC, sv.Ho_ten ASC`,
    [
      { name: 'idLop', type: sql.Int, value: idLop },
      { name: 'className', type: sql.NVarChar(100), value: className }
    ],
    { username: 'homeroom-students' }
  );
  const students = studentsRes.recordset;
  if (students.length === 0) return { className, classCode, students: [], plannedCourses };

  // 5. Lấy tất cả môn đăng ký của các SV trong kỳ này
  const studentIds = students.map(s => `'${s.ID_sv}'`).join(',');
  const regRes = await safeQuery(pool,
    `SELECT
      ds.ID_sv,
      mh.ID_mon AS courseId,
      mh.Ky_hieu AS courseCode,
      mh.Ten_mon AS courseName,
      mtc.So_tin_chi AS credits,
      ltc.Ten_lop_hp AS classSection
    FROM STU_DanhSachLopTinChi ds
    JOIN PLAN_LopTinChi_TC ltc ON ds.ID_lop_tc = ltc.ID_lop_tc
    JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
    JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
    WHERE ds.ID_sv IN (${studentIds})
      AND ISNULL(ds.Huy_dang_ky, 0) = 0
      AND ISNULL(ltc.Huy_lop, 0) = 0
      AND mtc.Ky_dang_ky IN (${kyList})`,
    [],
    { username: 'homeroom-student-registrations' }
  );

  // Nhóm môn theo ID_sv (normalized key)
  const regByStudent = {};
  for (const r of regRes.recordset) {
    const key = String(r.ID_sv).toLowerCase();
    if (!regByStudent[key]) regByStudent[key] = [];
    regByStudent[key].push(r);
  }

  // 6. Lấy lịch sử điểm các kỳ trước của các SV để phát hiện môn học lại / cải thiện
  const pastGradesRes = await safeQuery(pool,
    `SELECT DISTINCT d.ID_sv, d.ID_mon AS courseId
    FROM MARK_Diem_TC d
    WHERE d.ID_sv IN (${studentIds})
      AND NOT (d.Hoc_ky = @hocKy AND (d.Nam_hoc = @namHoc OR d.Nam_hoc = REPLACE(@namHoc, '-', '_')))`,
    [
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: String(namHoc || '') }
    ],
    { username: 'homeroom-past-grades' }
  );

  const pastGradesByStudent = {};
  for (const g of pastGradesRes.recordset) {
    const key = String(g.ID_sv).toLowerCase();
    if (!pastGradesByStudent[key]) pastGradesByStudent[key] = new Set();
    pastGradesByStudent[key].add(g.courseId);
  }

  // 7. Tổng hợp kết quả cho từng sinh viên
  const fullStudents = students.map(s => {
    const sId = String(s.ID_sv).toLowerCase();
    const myRegs = regByStudent[sId] || [];
    const myPastCourses = pastGradesByStudent[sId] || new Set();

    let totalCredits = 0;
    const registeredCourses = myRegs.map(r => {
      totalCredits += (r.credits || 0);
      const isRetake = myPastCourses.has(r.courseId);
      return {
        courseId: r.courseId,
        courseCode: r.courseCode,
        courseName: r.courseName,
        credits: r.credits,
        classSection: r.classSection,
        isRetake,
        tag: isRetake ? 'Học lại / Cải thiện' : 'Học lần đầu'
      };
    });

    const myRegisteredCourseIds = new Set(myRegs.map(r => r.courseId));
    const missingPlannedCourses = plannedCourses.filter(p => !myRegisteredCourseIds.has(p.courseId));
    const hasWarning = missingPlannedCourses.length > 0 && s.statusId === 0;

    return {
      studentId: s.ID_sv,
      studentCode: s.studentCode,
      studentName: s.studentName,
      studentClass: s.studentClass,
      statusId: s.statusId,
      statusName: s.statusName,
      phone: s.phone || '',
      email: s.email || '',
      totalCredits,
      registeredCount: registeredCourses.length,
      hasWarning,
      missingPlannedCourses,
      registeredCourses
    };
  });

  return {
    className,
    classCode,
    plannedCourses,
    students: fullStudents
  };
}

/**
 * Danh sách sinh viên của lớp chủ nhiệm (thông tin cơ bản, chưa có học phí).
 * Học phí được tính riêng bằng financeReader + financeCalculator (dùng chung với màn SV).
 */
async function getHomeroomStudentsBasic(pool, idLop) {
  const classRes = await safeQuery(pool,
    `SELECT ID_lop, Ma_lop, Ten_lop FROM STU_Lop WHERE ID_lop = @idLop`,
    [{ name: 'idLop', type: sql.Int, value: idLop }],
    { username: 'homeroom-finance-class' }
  );
  if (classRes.recordset.length === 0) return { className: '', classCode: '', students: [] };
  const classInfo = classRes.recordset[0];

  const result = await safeQuery(pool,
    `SELECT
      sv.ID_sv,
      sv.Ma_sv AS studentCode,
      sv.Ho_ten AS studentName,
      ds.Trang_thai AS statusId,
      COALESCE(tt.Trang_thai, 'Chưa rõ') AS statusName,
      sv.Dienthoai_canhan AS phone,
      COALESCE(sv.EmailTruong, sv.Email, '') AS email
    FROM STU_DanhSach ds
    JOIN STU_HoSoSinhVien sv ON ds.ID_sv = sv.ID_sv
    LEFT JOIN dmTrangThaiHoc tt ON ds.Trang_thai = tt.ID_tt
    WHERE ds.ID_lop = @idLop
    ORDER BY ds.Trang_thai ASC, sv.Ho_ten ASC`,
    [{ name: 'idLop', type: sql.Int, value: idLop }],
    { username: 'homeroom-finance-students' }
  );

  return {
    className: classInfo.Ten_lop || '',
    classCode: classInfo.Ma_lop || '',
    students: result.recordset
  };
}

/**
 * Tìm sinh viên theo mã SV NHƯNG chỉ trong đúng lớp idLop (chặn mượn lớp mình để xem SV lớp khác).
 */
async function findStudentInClass(pool, idLop, studentCode) {
  const result = await safeQuery(pool,
    `SELECT TOP 1
      sv.ID_sv,
      sv.Ma_sv AS studentCode,
      sv.Ho_ten AS studentName,
      l.Ten_lop AS studentClass,
      ds.Trang_thai AS statusId,
      COALESCE(tt.Trang_thai, 'Chưa rõ') AS statusName,
      sv.Dienthoai_canhan AS phone,
      COALESCE(sv.EmailTruong, sv.Email, '') AS email
    FROM STU_DanhSach ds
    JOIN STU_HoSoSinhVien sv ON ds.ID_sv = sv.ID_sv
    JOIN STU_Lop l ON l.ID_lop = ds.ID_lop
    LEFT JOIN dmTrangThaiHoc tt ON ds.Trang_thai = tt.ID_tt
    WHERE ds.ID_lop = @idLop AND UPPER(LTRIM(RTRIM(sv.Ma_sv))) = UPPER(@studentCode)`,
    [
      { name: 'idLop', type: sql.Int, value: idLop },
      { name: 'studentCode', type: sql.NVarChar(50), value: studentCode }
    ],
    { username: 'homeroom-student' }
  );
  return result.recordset[0] || null;
}

// Truy vấn học phí theo CẢ LỚP — cùng cột / cùng điều kiện với các hàm theo từng SV
// (getAllStudentFinance, getStudentExemptions, getStudentFinanceSummaryByTerm), thêm cột ID_sv để tách theo SV.
const CLASS_STUDENTS_SUBQUERY = 'SELECT ds.ID_sv FROM STU_DanhSach ds WHERE ds.ID_lop = @idLop';

async function getClassReceipts(pool, idLop) {
  const result = await safeQuery(pool,
    `SELECT
      bl.ID_sv,
      bl.ID_bien_lai, bl.So_phieu, bl.Ngay_thu, bl.So_tien,
      bl.Hoc_ky, bl.Nam_hoc, bl.Lan_thu, bl.Ghi_chu, bl.Thu_chi, bl.Noi_dung
    FROM ACC_BienLaiThu bl
    WHERE bl.ID_sv IN (${CLASS_STUDENTS_SUBQUERY})
      AND ISNULL(bl.Huy_phieu, 0) = 0
    ORDER BY bl.Nam_hoc, bl.Hoc_ky, bl.Ngay_thu DESC`,
    [{ name: 'idLop', type: sql.Int, value: idLop }],
    { username: 'class-finance-receipts' }
  );
  return result.recordset;
}

async function getClassExemptions(pool, idLop) {
  const result = await safeQuery(pool,
    `SELECT ID_sv, Hoc_ky, Nam_hoc, Phan_tram, So_tien_MG
     FROM ACC_DanhSachMienGiamHocPhi
     WHERE ID_sv IN (${CLASS_STUDENTS_SUBQUERY})`,
    [{ name: 'idLop', type: sql.Int, value: idLop }],
    { username: 'class-finance-exemptions' }
  );
  return result.recordset;
}

async function getClassFinanceSummaryByTerm(pool, idLop) {
  const result = await safeQuery(pool,
    `SELECT ID_sv, Hoc_ky, Nam_hoc, So_tien_phai_nop, So_tien_mien_giam, So_tien_nop, So_tien_da_nop, So_tien_tra_lai, Thieu_thua
     FROM ACC_TongHopCongNoHocPhiTheoKy
     WHERE ID_sv IN (${CLASS_STUDENTS_SUBQUERY})`,
    [{ name: 'idLop', type: sql.Int, value: idLop }],
    { username: 'class-finance-summary-terms' }
  );
  return result.recordset;
}

// ═══════════════════════════════════════
// BULK QUERIES — Dùng cho Cron 3AM (toàn trường, kỳ hiện tại)
// ═══════════════════════════════════════

/**
 * Bulk TKB toàn trường — 1 query thay vì N queries
 */
async function bulkSchedules(pool, hocKy, namHoc) {
  const kyDangKys = await findAllKyDangKy(pool, hocKy, namHoc);
  if (kyDangKys.length === 0) return [];
  const kyList = kyDangKys.join(',');

  const result = await safeQuery(pool,
    `SELECT
      sv.Ma_sv,
      sk.Thu, sk.Tiet, sk.So_tiet, sk.Tu_ngay, sk.Den_ngay, sk.Tu_tuan, sk.Den_tuan,
      mh.Ky_hieu AS courseCode, mh.Ten_mon AS courseName,
      ll.Ho_ten AS teacherName,
      mtc.So_tin_chi AS credits,
      COALESCE(
        CASE
          WHEN nha.Ten_nha IS NOT NULL AND nha.Ten_nha NOT LIKE '%Nông Lâm%'
            THEN ph.So_phong + ' (' + nha.Ten_nha + ')'
          ELSE ph.So_phong
        END,
        ph.So_phong,
        ''
      ) AS Phong
    FROM PLAN_SukiensTinChi_TC sk
    JOIN PLAN_LopTinChi_TC ltc ON sk.ID_lop_tc = ltc.ID_lop_tc
    JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
    JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
    LEFT JOIN dmPhongHoc ph ON sk.ID_phong = ph.ID_phong
    LEFT JOIN dmToaNha nha ON ph.ID_nha = nha.ID_nha
    LEFT JOIN HR_LyLich ll ON COALESCE(sk.ID_cb, ltc.ID_cb) = ll.ID_cb
    JOIN STU_DanhSachLopTinChi ds ON ds.ID_lop_tc = ltc.ID_lop_tc
    JOIN STU_HoSoSinhVien sv ON ds.ID_sv = sv.ID_sv
    WHERE ISNULL(ds.Huy_dang_ky, 0) = 0
      AND ISNULL(ltc.Huy_lop, 0) = 0
      AND mtc.Ky_dang_ky IN (${kyList})
    ORDER BY sv.Ma_sv, sk.Thu, sk.Tiet`,
    [],
    { username: 'cron-bulk-schedules' }
  );
  return result.recordset;
}

/**
 * Bulk lịch thi toàn trường
 */
async function bulkExams(pool, hocKy, namHoc) {
  const result = await safeQuery(pool,
    `SELECT
      sv.Ma_sv,
      thi.Ngay_thi, thi.Ca_thi, thi.Hinh_thuc_thi AS Hinh_thuc,
      thi.Lan_thi, thi.So_tiet,
      ph.So_phong AS Phong,
      mh.Ky_hieu AS courseCode, mh.Ten_mon AS courseName,
      ct.So_bao_danh
    FROM MARK_TochucThiChiTiet_TC ct
    JOIN MARK_TochucThi_TC thi ON ct.ID_thi = thi.ID_thi
    JOIN dmMonHoc mh ON thi.ID_mon = mh.ID_mon
    JOIN STU_HoSoSinhVien sv ON ct.ID_sv = sv.ID_sv
    LEFT JOIN PLAN_PhongHoc ph ON ct.ID_phong_thi = ph.ID_phong
    WHERE thi.Hoc_ky = @hocKy AND thi.Nam_hoc = @namHoc
    ORDER BY sv.Ma_sv, thi.Ngay_thi`,
    [
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: namHoc }
    ],
    { username: 'cron-bulk-exams' }
  );
  return result.recordset;
}

/**
 * Bulk điểm toàn trường — kỳ hiện tại
 */
async function bulkGrades(pool, hocKy, namHoc) {
  const result = await safeQuery(pool,
    `SELECT
      sv.Ma_sv,
      mh.Ky_hieu AS courseCode, mh.Ten_mon AS courseName,
      dt.Diem_thi, dt.TBCMH, dt.Diem_chu,
      dt.Lan_hoc, dt.Lan_thi
    FROM MARK_Diem_TC d
    JOIN STU_HoSoSinhVien sv ON d.ID_sv = sv.ID_sv
    JOIN dmMonHoc mh ON d.ID_mon = mh.ID_mon
    LEFT JOIN MARK_DiemThi_TC dt ON dt.ID_diem = d.ID_diem
    WHERE d.Hoc_ky = @hocKy AND d.Nam_hoc = @namHoc
    ORDER BY sv.Ma_sv, mh.Ten_mon`,
    [
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: namHoc }
    ],
    { username: 'cron-bulk-grades' }
  );
  return result.recordset;
}

/**
 * Bulk học phí toàn trường — kỳ hiện tại
 */
async function bulkFinance(pool, hocKy, namHoc) {
  const result = await safeQuery(pool,
    `SELECT
      sv.Ma_sv,
      bl.So_phieu, bl.Ngay_thu, bl.So_tien,
      bl.Lan_thu, bl.Thu_chi, bl.Noi_dung
    FROM ACC_BienLaiThu bl
    JOIN STU_HoSoSinhVien sv ON bl.ID_sv = sv.ID_sv
    WHERE bl.Hoc_ky = @hocKy AND bl.Nam_hoc = @namHoc
      AND ISNULL(bl.Huy_phieu, 0) = 0
      AND bl.So_tien > 0
    ORDER BY sv.Ma_sv, bl.Ngay_thu DESC`,
    [
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: namHoc }
    ],
    { username: 'cron-bulk-finance' }
  );
  return result.recordset;
}

/**
 * Bulk điểm rèn luyện toàn trường — kỳ hiện tại
 */
async function bulkDRL(pool, hocKy, namHoc) {
  const result = await safeQuery(pool,
    `SELECT
      sv.Ma_sv,
      SUM(drl.Diem) AS Diem
    FROM STU_DiemRenLuyen drl
    JOIN STU_HoSoSinhVien sv ON drl.ID_sv = sv.ID_sv
    WHERE drl.Hoc_ky = @hocKy AND drl.Nam_hoc = @namHoc
    GROUP BY sv.Ma_sv
    ORDER BY sv.Ma_sv`,
    [
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: namHoc }
    ],
    { username: 'cron-bulk-drl' }
  );
  return result.recordset;
}

// ═══════════════════════════════════════
// SURVEY (KHẢO SÁT) QUERIES
// ═══════════════════════════════════════

/**
 * Lấy danh sách ID_mon mà SV đã khảo sát trong năm học
 * Bảng: QLDG_KetQua_MonSinhVien{year} (tên động theo năm)
 * Logic: SV KS theo ID_lop_tc → map về ID_mon qua PLAN chain
 * 
 * @returns {Set<string>} Set of ID_mon (as string) đã khảo sát
 */
async function getStudentSurveyedCourses(pool, idSv, namHoc) {
  // Build dynamic table name: "2025-2026" → "QLDG_KetQua_MonSinhVien2025_2026"
  const tableName = `QLDG_KetQua_MonSinhVien${namHoc.replace('-', '_')}`;
  
  // Kiểm tra bảng tồn tại (tránh lỗi nếu chưa tạo bảng cho năm đó)
  const tableCheck = await safeQuery(pool,
    `SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME = @tableName`,
    [{ name: 'tableName', type: sql.NVarChar(200), value: tableName }],
    { username: 'survey-check' }
  );
  
  if (tableCheck.recordset.length === 0) {
    console.warn(`⚠️ [Survey] Bảng ${tableName} chưa tồn tại`);
    return new Set(); // Trả về empty → tất cả môn được hiện điểm (không có KS)
  }
  
  // Lấy ID_lop_tc đã KS → map về ID_mon
  const result = await safeQuery(pool,
    `SELECT DISTINCT mtc.ID_mon
     FROM ${tableName} kq
     JOIN PLAN_LopTinChi_TC ltc ON kq.ID_lop_tc = ltc.ID_lop_tc
     JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
     WHERE kq.ID_sv = @idSv`,
    [{ name: 'idSv', type: sql.UniqueIdentifier, value: idSv }],
    { username: 'survey-courses' }
  );
  
  return new Set(result.recordset.map(r => String(r.ID_mon)));
}

/**
 * Lấy danh sách ID_mon được miễn khảo sát
 * Bảng: QLDG_MonKhongDanhGia
 */
async function getExemptCourseIds(pool) {
  const result = await safeQuery(pool,
    `SELECT ID_mon FROM QLDG_MonKhongDanhGia`,
    [],
    { username: 'survey-exempt' }
  );
  return new Set(result.recordset.map(r => String(r.ID_mon)));
}

/**
 * Kiểm tra đợt khảo sát có đang active không
 * Bảng: QLDG_PhamViDanhGia (LoaiDanhGia_ID=14 = KS môn học)
 */
async function isSurveyActive(pool) {
  const result = await safeQuery(pool,
    `SELECT TOP 1 ID, Ten_dot_danh_gia, Tu_ngay, Den_ngay
     FROM QLDG_PhamViDanhGia
     WHERE QLDG_LoaiDanhGia_ID = 14 AND isActive = 1
       AND (NotCheckTime = 1 OR (Tu_ngay <= GETDATE() AND Den_ngay >= GETDATE()))
     ORDER BY ID DESC`,
    [],
    { username: 'survey-active' }
  );
  return result.recordset[0] || null;
}

/**
 * Lấy điểm + trạng thái khảo sát cho 1 SV
 * Chỉ trả về điểm của môn đã KS (trên Cổng Web Trường HOẶC trên App) hoặc miễn KS
 * Môn chưa KS → trả về info nhưng ẩn điểm
 * @param {Object} [options] - { extraSurveyedMonIds: Set<string>, appCampaignInfo: { id, name, deadline }|null }
 */
async function getStudentGradesWithSurvey(pool, idSv, hocKy, namHoc, options = {}) {
  // 1. Lấy toàn bộ điểm
  const gradesResult = await safeQuery(pool,
    `WITH BestExam AS (
      SELECT 
        ID_diem, Diem_thi, TBCMH, Diem_chu, Diem_so, Lan_hoc, Lan_thi,
        ROW_NUMBER() OVER (
          PARTITION BY ID_diem 
          ORDER BY ISNULL(Diem_so, -1) DESC, ISNULL(TBCMH, -1) DESC, ISNULL(Lan_thi, 1) DESC
        ) AS rn
      FROM MARK_DiemThi_TC
    ),
    BestCC AS (
      SELECT ID_diem, Diem AS processGrade,
        ROW_NUMBER() OVER (PARTITION BY ID_diem ORDER BY ISNULL(Diem, -1) DESC) AS rn
      FROM MARK_DiemThanhPhan_TC
      WHERE ID_thanh_phan = 1
    ),
    BestGK AS (
      SELECT ID_diem, Diem AS midtermGrade,
        ROW_NUMBER() OVER (PARTITION BY ID_diem ORDER BY ISNULL(Diem, -1) DESC) AS rn
      FROM MARK_DiemThanhPhan_TC
      WHERE ID_thanh_phan = 2
    )
    SELECT
      d.ID_mon,
      mh.Ky_hieu AS courseCode, mh.Ten_mon AS courseName, ISNULL(NULLIF(mh.So_hoc_trinh_mh, 0), mh.So_hoc_trinh) AS credits,
      mh.ThuocTinhMon, mh.Mon_chung_chi, mh.ID_bm, mh.Tinh_chat_mon,
      cc.processGrade, gk.midtermGrade,
      dt.Diem_thi, dt.TBCMH, dt.Diem_chu, dt.Diem_so AS grade4,
      dt.Lan_hoc, dt.Lan_thi,
      d.Hoc_ky, d.Nam_hoc
    FROM MARK_Diem_TC d
    JOIN dmMonHoc mh ON d.ID_mon = mh.ID_mon
    LEFT JOIN BestExam dt ON dt.ID_diem = d.ID_diem AND dt.rn = 1
    LEFT JOIN BestCC cc ON cc.ID_diem = d.ID_diem AND cc.rn = 1
    LEFT JOIN BestGK gk ON gk.ID_diem = d.ID_diem AND gk.rn = 1
    WHERE d.ID_sv = @idSv
      AND d.Hoc_ky = @hocKy AND d.Nam_hoc = @namHoc
    ORDER BY mh.Ten_mon`,
    [
      { name: 'idSv', type: sql.UniqueIdentifier, value: idSv },
      { name: 'hocKy', type: sql.Int, value: hocKy },
      { name: 'namHoc', type: sql.NVarChar(50), value: namHoc }
    ],
    { username: 'student-grades-survey' }
  );

  // 2. Check đợt KS có active không (trên CSDL Trường HOẶC đợt khóa điểm trên App)
  const surveyDot = await isSurveyActive(pool);
  const appCampaignInfo = options && options.appCampaignInfo ? options.appCampaignInfo : null;
  const activeSurveyMeta = appCampaignInfo
    ? { campaignId: appCampaignInfo.id, name: appCampaignInfo.name, deadline: appCampaignInfo.deadline }
    : surveyDot
    ? { campaignId: null, name: surveyDot.Ten_dot_danh_gia, deadline: surveyDot.Den_ngay }
    : null;
  
  // Nếu không có đợt KS active → hiện hết
  if (!activeSurveyMeta) {
    return {
      grades: gradesResult.recordset.map(g => ({
        ...g,
        credits: g.credits != null ? Number(g.credits) : 0,
        grade4: g.grade4 != null ? Number(g.grade4) : null,
        surveyCompleted: true,
        ID_mon: undefined
      })),
      surveyActive: false,
      surveyInfo: null,
      stats: { total: gradesResult.recordset.length, visible: gradesResult.recordset.length, hidden: 0 }
    };
  }

  // 3. Lấy môn đã KS (Cổng Web Trường + App) + môn miễn KS
  const [webSurveyedIds, exemptIds] = await Promise.all([
    getStudentSurveyedCourses(pool, idSv, namHoc),
    getExemptCourseIds(pool)
  ]);
  const appSurveyedIds = options && options.extraSurveyedMonIds instanceof Set ? options.extraSurveyedMonIds : new Set();

  // 4. Filter: môn đã KS (App hoặc Web) hoặc miễn KS → hiện điểm, còn lại → ẩn
  const grades = gradesResult.recordset.map(g => {
    const idMon = String(g.ID_mon);
    const surveyed = webSurveyedIds.has(idMon) || appSurveyedIds.has(idMon);
    const exempt = exemptIds.has(idMon);
    const canView = surveyed || exempt;

    return {
      idMon,
      courseCode: g.courseCode,
      courseName: g.courseName,
      credits: g.credits != null ? Number(g.credits) : 0,
      Diem_thi: canView ? g.Diem_thi : null,
      TBCMH: canView ? g.TBCMH : null,
      Diem_chu: canView ? g.Diem_chu : null,
      grade4: canView ? (g.grade4 != null ? Number(g.grade4) : null) : null,
      Lan_hoc: g.Lan_hoc,
      Lan_thi: g.Lan_thi,
      Hoc_ky: g.Hoc_ky,
      Nam_hoc: g.Nam_hoc,
      surveyCompleted: canView,
      surveyExempt: exempt
    };
  });

  const visible = grades.filter(g => g.surveyCompleted).length;

  return {
    grades,
    surveyActive: true,
    surveyInfo: activeSurveyMeta,
    stats: {
      total: grades.length,
      visible,
      hidden: grades.length - visible
    }
  };
}

/**
 * Lấy bộ lọc Khung CTĐT từ CSDL trường: Hệ đào tạo, Khoa/Đơn vị, Khóa học
 */
async function getCurriculumFilters(pool) {
  try {
    const qHe = await safeQuery(pool,
      `SELECT ID AS idHe, Ten_he_dt AS name 
       FROM STU_HeDaoTao 
       ORDER BY ID`,
      [],
      { username: 'admin-curriculum-filters' }
    );

    const qKhoa = await safeQuery(pool,
      `SELECT ID_khoa AS idKhoa, RTRIM(Ma_khoa) AS code, Ten_khoa AS name 
       FROM dmKhoa 
       WHERE isActive = 1 
       ORDER BY Ten_khoa`,
      [],
      { username: 'admin-curriculum-filters' }
    );

    const qCohort = await safeQuery(pool,
      `SELECT DISTINCT Khoa_hoc AS cohort
       FROM PLAN_ChuongTrinhDaoTao
       WHERE Khoa_hoc IS NOT NULL AND Khoa_hoc > 0
       ORDER BY Khoa_hoc DESC`,
      [],
      { username: 'admin-curriculum-filters' }
    );

    return {
      trainingSystems: qHe.recordset || [],
      faculties: qKhoa.recordset || [],
      cohorts: (qCohort.recordset || []).map(r => r.cohort)
    };
  } catch (e) {
    console.error('❌ [tuafQueries] getCurriculumFilters error:', e.message);
    return {
      trainingSystems: [
        { idHe: 1, name: 'Chính quy' },
        { idHe: 4, name: 'Mở rộng' },
        { idHe: 5, name: 'Vừa làm vừa học' }
      ],
      faculties: [],
      cohorts: [58, 57, 56, 55, 54, 53, 52, 51, 50]
    };
  }
}

/**
 * Lấy danh sách các Khóa học có CTĐT trong CSDL trường
 */
async function getCohorts(pool) {
  try {
    const result = await safeQuery(pool,
      `SELECT DISTINCT Khoa_hoc AS cohort
       FROM PLAN_ChuongTrinhDaoTao
       WHERE Khoa_hoc IS NOT NULL AND Khoa_hoc > 0
       ORDER BY Khoa_hoc DESC`,
      [],
      { username: 'admin-curriculum' }
    );
    return result.recordset.map(r => r.cohort);
  } catch (e) {
    console.error('❌ [tuafQueries] getCohorts error:', e.message);
    return [58, 57, 56, 55, 54, 53, 52, 51, 50];
  }
}

/**
 * Lấy danh sách các Ngành / Chuyên ngành đào tạo lọc theo Khóa, Hệ đào tạo và Khoa
 */
async function getMajorsByCohort(pool, options = {}) {
  const cohort = typeof options === 'object' ? (options.cohort || 56) : options;
  const idHe = typeof options === 'object' && options.idHe ? parseInt(options.idHe) : null;
  const idKhoa = typeof options === 'object' && options.idKhoa ? parseInt(options.idKhoa) : null;

  try {
    const whereClauses = ['ct.Khoa_hoc = @cohort'];
    const params = [{ name: 'cohort', type: sql.Int, value: parseInt(cohort) || 56 }];

    if (idHe) {
      whereClauses.push('ct.ID_he = @idHe');
      params.push({ name: 'idHe', type: sql.Int, value: idHe });
    }

    if (idKhoa) {
      whereClauses.push('ct.ID_khoa = @idKhoa');
      params.push({ name: 'idKhoa', type: sql.Int, value: idKhoa });
    }

    const result = await safeQuery(pool,
      `SELECT DISTINCT
         ct.ID_dt AS idDt,
         ct.Khoa_hoc AS cohort,
         ct.ID_he AS idHe,
         he.Ten_he_dt AS trainingSystemName,
         ct.ID_khoa AS idKhoa,
         k.Ten_khoa AS facultyName,
         ct.ID_chuyen_nganh AS idChuyenNganh,
         ct.So_hoc_trinh AS totalCredits,
         ct.So_ky_hoc AS totalSemesters,
         COALESCE(cn.Ma_chuyen_nganh, n.Ma_nganh, CAST(ct.ID_dt AS VARCHAR)) AS majorCode,
         COALESCE(cn.Chuyen_nganh, n.Ten_nganh, 'Ngành ' + CAST(ct.ID_dt AS VARCHAR)) AS majorName,
         cn.Chuyen_nganh AS specializationName,
         n.Ten_nganh AS baseMajorName
       FROM PLAN_ChuongTrinhDaoTao ct
       LEFT JOIN STU_HeDaoTao he ON ct.ID_he = he.ID
       LEFT JOIN dmKhoa k ON ct.ID_khoa = k.ID_khoa
       LEFT JOIN dmChuyenNganh cn ON ct.ID_chuyen_nganh = cn.ID_chuyen_nganh
       LEFT JOIN dmNganh n ON cn.ID_nganh = n.ID_nganh
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY majorName`,
      params,
      { username: 'admin-curriculum' }
    );
    return result.recordset;
  } catch (e) {
    console.error('❌ [tuafQueries] getMajorsByCohort error:', e.message);
    return [];
  }
}

/**
 * Lấy danh sách các Lớp sinh viên đang được gán vào Khung CTĐT (l.ID_dt = @idDt)
 */
async function getClassesByCurriculum(pool, idDt) {
  if (!idDt) return [];
  try {
    const result = await safeQuery(pool,
      `SELECT 
         l.ID_lop AS classId,
         RTRIM(l.Ma_lop) AS classCode,
         RTRIM(l.Ten_lop) AS className,
         l.Khoa_hoc AS cohort,
         l.ID_dt AS idDt,
         cb.Ho_ten AS homeroomTeacher,
         COUNT(ds.ID_sv) AS studentCount
       FROM STU_Lop l
       LEFT JOIN STU_DanhSach ds ON l.ID_lop = ds.ID_lop
       LEFT JOIN HR_LyLich cb ON l.ID_cb = cb.ID_cb
       WHERE l.ID_dt = @idDt
       GROUP BY l.ID_lop, l.Ma_lop, l.Ten_lop, l.Khoa_hoc, l.ID_dt, cb.Ho_ten
       ORDER BY l.Ma_lop, l.Ten_lop`,
      [{ name: 'idDt', type: sql.Int, value: parseInt(idDt) }],
      { username: 'admin-curriculum-classes' }
    );
    return result.recordset || [];
  } catch (e) {
    console.error('❌ [tuafQueries] getClassesByCurriculum error:', e.message);
    return [];
  }
}

/**
 * Lấy danh sách toàn bộ các lớp học phần diễn ra trong ngày trên toàn trường (phục vụ Thanh tra đào tạo)
/**
 * Lấy danh sách lớp học theo ngày cho Thanh tra kèm thông tin kế hoạch học LMS (Trực tuyến)
 * @param {sql.ConnectionPool} pool
 * @param {string} dateStr - 'YYYY-MM-DD'
 * @param {number} thuSql - 0=Thứ 2 .. 6=Chủ Nhật
 */
async function getInspectorClassesByDate(pool, dateStr, thuSql) {
  const { computeStudyWeek, summarizeClassLms } = require('../utils/lmsCalculator');
  try {
    const result = await safeQuery(pool,
      `SELECT
        sk.ID AS scheduleEventId,
        sk.Thu,
        sk.Tiet AS startPeriod,
        sk.So_tiet AS periodCount,
        sk.Tu_ngay AS fromDate,
        sk.Den_ngay AS toDate,
        sk.Tu_tuan AS fromWeek,
        sk.Den_tuan AS toWeek,
        mh.Ky_hieu AS courseCode,
        mh.Ten_mon AS courseName,
        mtc.So_tin_chi AS credits,
        ISNULL(mtc.Ly_thuyet, 0) AS theoryPeriods,
        ISNULL(mtc.Thuc_hanh, 0) AS practicePeriods,
        ISNULL(ltc.isThuc_hanh, 0) AS isPractice,
        COALESCE(
          CASE
            WHEN nha.Ten_nha IS NOT NULL AND nha.Ten_nha NOT LIKE '%Nông Lâm%'
              THEN LTRIM(RTRIM(REPLACE(REPLACE(ph.So_phong, CHAR(13), ''), CHAR(10), ''))) + ' (' + LTRIM(RTRIM(nha.Ten_nha)) + ')'
            ELSE LTRIM(RTRIM(REPLACE(REPLACE(ph.So_phong, CHAR(13), ''), CHAR(10), '')))
          END,
          LTRIM(RTRIM(REPLACE(REPLACE(ph.So_phong, CHAR(13), ''), CHAR(10), ''))),
          ''
        ) AS room,
        ltc.ID_lop_tc AS idLopTc,
        ltc.Ten_lop_hp AS classCode,
        COALESCE(cb.Ho_ten, 'Chưa phân công') AS teacherName,
        COALESCE(sk.ID_cb, ltc.ID_cb) AS lecturerId,
        cb.Ma_cb AS lecturerMaCb,
        cb.Email AS lecturerEmail,
        (
          SELECT COUNT(1)
          FROM STU_DanhSachLopTinChi dsltc
          WHERE dsltc.ID_lop_tc = ltc.ID_lop_tc AND ISNULL(dsltc.Huy_dang_ky, 0) = 0
        ) AS studentCount
      FROM PLAN_SukiensTinChi_TC sk
      JOIN PLAN_LopTinChi_TC ltc ON sk.ID_lop_tc = ltc.ID_lop_tc
      JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
      JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
      LEFT JOIN dmPhongHoc ph ON sk.ID_phong = ph.ID_phong
      LEFT JOIN dmToaNha nha ON ph.ID_nha = nha.ID_nha
      LEFT JOIN HR_LyLich cb ON cb.ID_cb = COALESCE(sk.ID_cb, ltc.ID_cb)
      WHERE sk.Thu = @thuSql
        AND sk.Tu_ngay <= @targetDate AND sk.Den_ngay >= @targetDate
        AND ISNULL(ltc.Huy_lop, 0) = 0
      ORDER BY sk.Tiet ASC, ltc.Ten_lop_hp ASC`,
      [
        { name: 'thuSql', type: sql.Int, value: thuSql },
        { name: 'targetDate', type: sql.Date, value: dateStr }
      ],
      { username: 'inspector-classes-by-date' }
    );

    const rows = result.recordset || [];
    const lmsByLopTc = new Map();

    // Truy vấn hàng loạt kế hoạch dạy trực tuyến (ID_hinh_thuc_giang = 2) từ PLAN_SuKienTinChi_TC_KhauBai
    const distinctLopIds = [...new Set(
      rows.map(r => parseInt(r.idLopTc, 10)).filter(n => Number.isInteger(n) && n > 0)
    )];

    if (distinctLopIds.length > 0) {
      try {
        // Chia lô 150 idLopTc để tránh vượt giới hạn tham số SQL Server
        for (let i = 0; i < distinctLopIds.length; i += 150) {
          const batchIds = distinctLopIds.slice(i, i + 150);
          const { placeholders, inputs } = buildInParams('lop', batchIds, sql.Int);
          const lmsRes = await safeQuery(pool,
            `SELECT
              sk.ID_lop_tc AS idLopTc,
              kb.ID_su_kien AS scheduleEventId,
              kb.Tuan_thu AS weekNumber,
              kb.ID_hinh_thuc_giang AS idHinhThucGiang,
              ISNULL(kb.So_tiet_lt, 0) AS soTietLt,
              ISNULL(kb.So_tiet_th, 0) AS soTietTh,
              ISNULL(sk.So_tiet, 0) AS eventPeriods,
              ISNULL(ltc.isThuc_hanh, 0) AS isPractice,
              kb.TenBai AS topic
            FROM PLAN_SuKienTinChi_TC_KhauBai kb
            JOIN PLAN_SukiensTinChi_TC sk ON kb.ID_su_kien = sk.ID
            JOIN PLAN_LopTinChi_TC ltc ON sk.ID_lop_tc = ltc.ID_lop_tc
            WHERE sk.ID_lop_tc IN (${placeholders})
              AND kb.ID_hinh_thuc_giang = 2`,
            inputs,
            { username: 'inspector-lms-khaubai' }
          );
          for (const lr of (lmsRes.recordset || [])) {
            const key = Number(lr.idLopTc);
            if (!lmsByLopTc.has(key)) lmsByLopTc.set(key, []);
            lmsByLopTc.get(key).push(lr);
          }
        }
      } catch (lmsErr) {
        console.warn('⚠️ [tuafQueries] Không thể tải kế hoạch LMS KhauBai:', lmsErr.message);
      }
    }

    return rows.map(r => {
      const currentWeek = computeStudyWeek(dateStr, r.fromDate, r.fromWeek, r.toWeek);
      const khauBaiRows = lmsByLopTc.get(Number(r.idLopTc)) || [];
      const lmsInfo = summarizeClassLms({
        courseInfo: {
          theoryPeriods: Number(r.theoryPeriods) || 0,
          practicePeriods: Number(r.practicePeriods) || 0,
          credits: Number(r.credits) || 0
        },
        khauBaiRows,
        scheduleEventId: r.scheduleEventId,
        currentWeek
      });

      return {
        ...r,
        room: (r.room || '').replace(/[\r\n]+/g, '').trim(),
        teacherName: (r.teacherName || 'Chưa phân công').replace(/[\r\n]+/g, '').trim(),
        classCode: (r.classCode || '').replace(/[\r\n]+/g, '').trim(),
        courseName: (r.courseName || '').replace(/[\r\n]+/g, '').trim(),
        lecturerMaCb: (r.lecturerMaCb || '').trim(),
        lecturerEmail: (r.lecturerEmail || '').trim(),
        studentCount: Number(r.studentCount) || 0,
        lmsInfo
      };
    });
  } catch (e) {
    console.error('❌ [tuafQueries] getInspectorClassesByDate error:', e.message);
    return [];
  }
}

/**
 * Tra cứu thông tin liên hệ (Ma_cb, Ho_ten, Email) của Giảng viên từ HR_LYLICH (Read-only)
 * Hỗ trợ tìm trực tiếp theo ID_cb hoặc fallback theo ID_lop_tc (nếu Schedule thiếu ID_cb)
 */
async function getLecturerContactByIdCb(pool, idCb, idLopTc = null) {
  try {
    const cleanIdCb = idCb ? String(idCb).trim() : '';
    if (cleanIdCb && cleanIdCb !== '00000000-0000-0000-0000-000000000000') {
      const res = await safeQuery(pool,
        `SELECT TOP 1 ID_cb AS idCb, Ma_cb AS maCb, Ho_ten AS fullName, Email AS email
         FROM HR_LYLICH
         WHERE CAST(ID_cb AS NVARCHAR(100)) = @idCb`,
        [{ name: 'idCb', type: sql.NVarChar(100), value: cleanIdCb }],
        { username: 'lecturer-contact-lookup' }
      );
      if (res.recordset && res.recordset.length > 0) {
        const row = res.recordset[0];
        return {
          idCb: String(row.idCb || '').trim(),
          maCb: String(row.maCb || '').trim(),
          fullName: String(row.fullName || '').trim(),
          email: String(row.email || '').trim()
        };
      }
    }

    const parsedLopId = parseInt(idLopTc, 10);
    if (Number.isInteger(parsedLopId) && parsedLopId > 0) {
      const res = await safeQuery(pool,
        `SELECT TOP 1 cb.ID_cb AS idCb, cb.Ma_cb AS maCb, cb.Ho_ten AS fullName, cb.Email AS email
         FROM PLAN_LopTinChi_TC ltc
         LEFT JOIN PLAN_SukiensTinChi_TC sk ON sk.ID_lop_tc = ltc.ID_lop_tc AND sk.ID_cb IS NOT NULL
         JOIN HR_LYLICH cb ON cb.ID_cb = COALESCE(sk.ID_cb, ltc.ID_cb)
         WHERE ltc.ID_lop_tc = @idLopTc`,
        [{ name: 'idLopTc', type: sql.Int, value: parsedLopId }],
        { username: 'lecturer-contact-by-lop' }
      );
      if (res.recordset && res.recordset.length > 0) {
        const row = res.recordset[0];
        return {
          idCb: String(row.idCb || '').trim(),
          maCb: String(row.maCb || '').trim(),
          fullName: String(row.fullName || '').trim(),
          email: String(row.email || '').trim()
        };
      }
    }

    return null;
  } catch (e) {
    console.warn('⚠️ [tuafQueries] getLecturerContactByIdCb error:', e.message);
    return null;
  }
}

/**
 * Lấy danh sách toàn bộ phòng thi / ca thi diễn ra trong ngày trên toàn trường (phục vụ Thanh tra Khảo thí)
 * Kết hợp cả hai phân hệ: TCT_DotThi_Phong (xếp lịch thi) và MARK_ToChucThiPhong_TC (tổ chức thi/nhập điểm)
 * @param {sql.ConnectionPool} pool
 * @param {string} dateStr - 'YYYY-MM-DD'
 */
async function getInspectorExamRoomsByDate(pool, dateStr) {
  const cleanStr = (val) => String(val || '').replace(/[\r\n]+/g, '').trim();
  const roomsList = [];
  const seenKeys = new Set();

  // 1. Truy vấn từ TCT_DotThi_Phong kết hợp TCT_DotThi, TCT_DotThi_Mon, MARK_ToChucThiPhong_TC
  try {
    const tctRes = await safeQuery(pool,
      `SELECT
        dtp.ID_dot_thi_phong AS idDotThiPhong,
        mtp.ID_phong_thi AS idPhongThi,
        dtp.Ngay_thi AS examDateRaw,
        COALESCE(NULLIF(LTRIM(RTRIM(mtp.Gio_thi)), ''), '') AS gioThi,
        COALESCE(dtp.Tu_tiet, mtp.Tu_tiet, 1) AS tuTiet,
        COALESCE(dtp.So_tiet, mtp.So_tiet, 2) AS soTiet,
        CASE
          WHEN dmph.So_phong IS NOT NULL AND nha.Ten_nha IS NOT NULL AND nha.Ten_nha NOT LIKE '%Nông Lâm%'
            THEN LTRIM(RTRIM(dmph.So_phong)) + ' (' + LTRIM(RTRIM(nha.Ten_nha)) + ')'
          WHEN dmph.So_phong IS NOT NULL AND dtp.Ten_phong IS NOT NULL AND LTRIM(RTRIM(dmph.So_phong)) <> LTRIM(RTRIM(dtp.Ten_phong))
            THEN LTRIM(RTRIM(dmph.So_phong)) + ' (' + LTRIM(RTRIM(dtp.Ten_phong)) + ')'
          ELSE COALESCE(dmph.So_phong, dtp.Ten_phong, mtp.Ten_phong, '')
        END AS room,
        COALESCE(
          NULLIF(dtp.Si_so, 0),
          NULLIF(mtp.So_sv, 0),
          (SELECT COUNT(1) FROM TCT_DotThi_ThiSinh ts WHERE ts.ID_dot_thi_phong = dtp.ID_dot_thi_phong),
          0
        ) AS studentCount,
        COALESCE(mh.Ky_hieu, '') AS courseCode,
        COALESCE(mh.Ten_mon, dt.Ten_dot, 'Môn thi học phần') AS courseName,
        COALESCE(dtm.ID_hinh_thuc, 1) AS hinhThucId,
        COALESCE(ht.Ten_hinh_thuc, '') AS tenHinhThuc,
        COALESCE(ht.So_phut_thi, 60) AS soPhutThi,
        COALESCE(dt.Lan_thi, 1) AS lanThi,
        COALESCE(dt.Ten_dot, '') AS tenDot,
        COALESCE(cb1.Ho_ten, '') AS cbCoiThi1,
        COALESCE(cb2.Ho_ten, '') AS cbCoiThi2
      FROM TCT_DotThi_Phong dtp
      LEFT JOIN TCT_DotThi dt ON dtp.ID_dot_thi = dt.ID_dot_thi
      LEFT JOIN MARK_ToChucThiPhong_TC mtp ON dtp.ID_dot_thi_phong = mtp.ID_dot_thi_phong
      OUTER APPLY (
        SELECT TOP 1 m.ID_mon, m.ID_hinh_thuc
        FROM TCT_DotThi_Mon m
        WHERE m.ID_dot_thi = dtp.ID_dot_thi
          AND (
            dtp.ID_mons = CAST(m.ID_mon AS VARCHAR)
            OR dtp.ID_mons LIKE '%,' + CAST(m.ID_mon AS VARCHAR) + ',%'
            OR dtp.ID_mons LIKE CAST(m.ID_mon AS VARCHAR) + ',%'
            OR dtp.ID_mons LIKE '%,' + CAST(m.ID_mon AS VARCHAR)
          )
      ) dtm
      LEFT JOIN dmMonHoc mh ON mh.ID_mon = COALESCE(
        dtm.ID_mon,
        CASE WHEN ISNUMERIC(dtp.ID_mons) = 1 THEN CAST(dtp.ID_mons AS INT) ELSE NULL END
      )
      LEFT JOIN dmHinhThucThi ht ON dtm.ID_hinh_thuc = ht.ID_hinh_thuc
      LEFT JOIN dmPhongHoc dmph ON COALESCE(dtp.ID_phong, mtp.ID_phong) = dmph.ID_phong
      LEFT JOIN dmToaNha nha ON dmph.ID_nha = nha.ID_nha
      LEFT JOIN HR_LyLich cb1 ON COALESCE(dtp.ID_cb_coi_thi1, mtp.ID_cb_coi_thi1) = cb1.ID_cb
      LEFT JOIN HR_LyLich cb2 ON COALESCE(dtp.ID_cb_coi_thi2, mtp.ID_cb_coi_thi2) = cb2.ID_cb
      WHERE CAST(dtp.Ngay_thi AS DATE) = @targetDate
      ORDER BY COALESCE(dtp.Tu_tiet, mtp.Tu_tiet, 1) ASC, room ASC`,
      [{ name: 'targetDate', type: sql.Date, value: dateStr }],
      { username: 'inspector-exams-tct' }
    );

    for (const r of (tctRes.recordset || [])) {
      const key = r.idDotThiPhong
        ? `dtp_${r.idDotThiPhong}`
        : `${cleanStr(r.courseCode)}_${cleanStr(r.room)}_${r.tuTiet}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        roomsList.push({
          idDotThiPhong: r.idDotThiPhong ? Number(r.idDotThiPhong) : null,
          idPhongThi: r.idPhongThi ? Number(r.idPhongThi) : null,
          gioThi: cleanStr(r.gioThi),
          tuTiet: r.tuTiet != null ? Number(r.tuTiet) : 1,
          soTiet: r.soTiet != null ? Number(r.soTiet) : 2,
          room: cleanStr(r.room),
          studentCount: Number(r.studentCount) || 0,
          courseCode: cleanStr(r.courseCode),
          courseName: cleanStr(r.courseName),
          hinhThucId: Number(r.hinhThucId) || 1,
          tenHinhThuc: cleanStr(r.tenHinhThuc),
          soPhutThi: Number(r.soPhutThi) || 60,
          lanThi: Number(r.lanThi) || 1,
          tenDot: cleanStr(r.tenDot),
          cbCoiThi1: cleanStr(r.cbCoiThi1),
          cbCoiThi2: cleanStr(r.cbCoiThi2)
        });
      }
    }
  } catch (errTct) {
    console.warn('⚠️ [tuafQueries] getInspectorExamRoomsByDate (TCT) warning:', errTct.message);
  }

  // 2. Truy vấn bổ sung từ MARK_ToChucThiPhong_TC (các phòng chỉ tạo bên phân hệ MARK)
  try {
    const markRes = await safeQuery(pool,
      `SELECT
        mtp.ID_dot_thi_phong AS idDotThiPhong,
        mtp.ID_phong_thi AS idPhongThi,
        COALESCE(mtp.Ngay_thi, thi.Ngay_thi) AS examDateRaw,
        COALESCE(NULLIF(LTRIM(RTRIM(mtp.Gio_thi)), ''), NULLIF(LTRIM(RTRIM(thi.Gio_thi)), ''), '') AS gioThi,
        COALESCE(mtp.Tu_tiet, 1) AS tuTiet,
        COALESCE(mtp.So_tiet, thi.So_tiet, 2) AS soTiet,
        CASE
          WHEN dmph.So_phong IS NOT NULL AND nha.Ten_nha IS NOT NULL AND nha.Ten_nha NOT LIKE '%Nông Lâm%'
            THEN LTRIM(RTRIM(dmph.So_phong)) + ' (' + LTRIM(RTRIM(nha.Ten_nha)) + ')'
          WHEN dmph.So_phong IS NOT NULL AND mtp.Ten_phong IS NOT NULL AND LTRIM(RTRIM(dmph.So_phong)) <> LTRIM(RTRIM(mtp.Ten_phong))
            THEN LTRIM(RTRIM(dmph.So_phong)) + ' (' + LTRIM(RTRIM(mtp.Ten_phong)) + ')'
          ELSE COALESCE(dmph.So_phong, mtp.Ten_phong, '')
        END AS room,
        COALESCE(
          NULLIF(mtp.So_sv, 0),
          (SELECT COUNT(1) FROM MARK_TochucThiChiTiet_TC ct WHERE ct.ID_phong_thi = mtp.ID_phong_thi),
          0
        ) AS studentCount,
        COALESCE(mh.Ky_hieu, '') AS courseCode,
        COALESCE(mh.Ten_mon, 'Môn thi học phần') AS courseName,
        COALESCE(thi.Hinh_thuc_thi, 1) AS hinhThucId,
        COALESCE(ht.Ten_hinh_thuc, '') AS tenHinhThuc,
        COALESCE(ht.So_phut_thi, 60) AS soPhutThi,
        COALESCE(thi.Lan_thi, 1) AS lanThi,
        CAST(COALESCE(thi.Dot_thi, 1) AS VARCHAR(50)) AS tenDot,
        COALESCE(cb1.Ho_ten, '') AS cbCoiThi1,
        COALESCE(cb2.Ho_ten, '') AS cbCoiThi2
      FROM MARK_ToChucThiPhong_TC mtp
      JOIN MARK_TochucThi_TC thi ON COALESCE(mtp.ID_thi_main, mtp.ID_thi_ke_hoach) = thi.ID_thi
      JOIN dmMonHoc mh ON thi.ID_mon = mh.ID_mon
      LEFT JOIN dmHinhThucThi ht ON thi.Hinh_thuc_thi = ht.ID_hinh_thuc
      LEFT JOIN dmPhongHoc dmph ON mtp.ID_phong = dmph.ID_phong
      LEFT JOIN dmToaNha nha ON dmph.ID_nha = nha.ID_nha
      LEFT JOIN HR_LyLich cb1 ON mtp.ID_cb_coi_thi1 = cb1.ID_cb
      LEFT JOIN HR_LyLich cb2 ON mtp.ID_cb_coi_thi2 = cb2.ID_cb
      WHERE CAST(COALESCE(mtp.Ngay_thi, thi.Ngay_thi) AS DATE) = @targetDate
      ORDER BY COALESCE(mtp.Tu_tiet, 1) ASC, room ASC`,
      [{ name: 'targetDate', type: sql.Date, value: dateStr }],
      { username: 'inspector-exams-mark' }
    );

    for (const r of (markRes.recordset || [])) {
      const dtpKey = r.idDotThiPhong ? `dtp_${r.idDotThiPhong}` : null;
      const ptKey = r.idPhongThi ? `pt_${r.idPhongThi}` : `${cleanStr(r.courseCode)}_${cleanStr(r.room)}_${r.tuTiet}`;
      if ((dtpKey && seenKeys.has(dtpKey)) || seenKeys.has(ptKey)) continue;
      if (dtpKey) seenKeys.add(dtpKey);
      seenKeys.add(ptKey);

      roomsList.push({
        idDotThiPhong: r.idDotThiPhong ? Number(r.idDotThiPhong) : null,
        idPhongThi: r.idPhongThi ? Number(r.idPhongThi) : null,
        gioThi: cleanStr(r.gioThi),
        tuTiet: r.tuTiet != null ? Number(r.tuTiet) : 1,
        soTiet: r.soTiet != null ? Number(r.soTiet) : 2,
        room: cleanStr(r.room),
        studentCount: Number(r.studentCount) || 0,
        courseCode: cleanStr(r.courseCode),
        courseName: cleanStr(r.courseName),
        hinhThucId: Number(r.hinhThucId) || 1,
        tenHinhThuc: cleanStr(r.tenHinhThuc),
        soPhutThi: Number(r.soPhutThi) || 60,
        lanThi: Number(r.lanThi) || 1,
        tenDot: cleanStr(r.tenDot),
        cbCoiThi1: cleanStr(r.cbCoiThi1),
        cbCoiThi2: cleanStr(r.cbCoiThi2)
      });
    }
  } catch (errMark) {
    console.warn('⚠️ [tuafQueries] getInspectorExamRoomsByDate (MARK) warning:', errMark.message);
  }

  return roomsList;
}

/**
 * Lấy đầy đủ thông tin Hệ đào tạo, Ngành, Chuyên ngành, Khóa, Lớp và ID_dt chuẩn của SV
 */
async function getStudentCurriculumSummary(pool, idSv) {
  try {
    const result = await safeQuery(pool,
      `SELECT TOP 1
         ct.ID_dt,
         COALESCE(ct.Khoa_hoc, l.Khoa_hoc) AS cohort,
         ct.So_hoc_trinh AS totalCredits,
         ct.So_ky_hoc AS totalSemesters,
         COALESCE(l.ID_he, ct.ID_he) AS trainingSystemId,
         COALESCE(he.Ma_he, '') AS trainingSystemCode,
         COALESCE(he.Ten_he, '') AS trainingSystemName,
         l.ID_lop AS classId,
         COALESCE(l.Ten_lop, l.Ma_lop, '') AS className,
         l.ThoiGianDaoTao AS durationYears,
         COALESCE(ng.Ma_nganh, cn.Ma_chuyen_nganh, '') AS majorCode,
         COALESCE(ng.Ten_nganh, cn.Chuyen_nganh, '') AS majorName,
         COALESCE(cn.Ma_chuyen_nganh, '') AS specialtyCode,
         COALESCE(cn.Chuyen_nganh, '') AS specialtyName,
         ISNULL(cn.Ky_thuat, 0) AS isTechnical,
         k.ID_khoa AS facultyId,
         COALESCE(k.Ten_khoa, '') AS facultyName
       FROM STU_DanhSach ds
       JOIN STU_Lop l ON ds.ID_lop = l.ID_lop
       JOIN PLAN_ChuongTrinhDaoTao ct ON ct.ID_dt = COALESCE(NULLIF(ds.ID_dt_sv, 0), l.ID_dt)
       LEFT JOIN dmHe he ON he.ID_he = COALESCE(l.ID_he, ct.ID_he)
       LEFT JOIN dmChuyenNganh cn ON cn.ID_chuyen_nganh = COALESCE(ct.ID_chuyen_nganh, l.ID_chuyen_nganh)
       LEFT JOIN dmNganh ng ON ng.ID_nganh = cn.ID_nganh
       LEFT JOIN dmKhoa k ON k.ID_khoa = COALESCE(l.ID_khoa, ct.ID_khoa, ng.ID_khoa)
       WHERE ds.ID_sv = @idSv
       ORDER BY CASE WHEN ISNULL(ds.Trang_thai, 0) = 0 THEN 0 ELSE 1 END, ds.ID_lop DESC`,
      [{ name: 'idSv', type: sql.NVarChar(100), value: String(idSv) }],
      { username: 'student-curriculum-summary' }
    );
    const row = result.recordset[0] || null;
    if (!row) return null;
    return {
      ...row,
      trainingSystemCode: String(row.trainingSystemCode || '').trim(),
      trainingSystemName: String(row.trainingSystemName || '').trim(),
      className: String(row.className || '').trim(),
      majorCode: String(row.majorCode || '').trim(),
      majorName: String(row.majorName || '').trim(),
      specialtyCode: String(row.specialtyCode || '').trim(),
      specialtyName: String(row.specialtyName || '').trim(),
      facultyName: String(row.facultyName || '').trim(),
      isTechnical: Boolean(row.isTechnical),
      durationYears: Number(row.durationYears) || 0
    };
  } catch (e) {
    console.error('❌ [tuafQueries] getStudentCurriculumSummary error:', e.message);
    return null;
  }
}

/**
 * Lấy dữ liệu thanh toán giờ giảng / duyệt tiền giảng của giảng viên
 * Ưu tiên: bảng TG_Sukien_TC_DuyetTienGiang (dữ liệu chính thức từ cổng giangvien.tuaf.edu.vn)
 * Fallback: nếu chưa có quyết toán đợt duyệt, tính toán ước tính theo TKB thực tế
 */
async function getLecturerTeachingPayment(pool, idCb, hocKy, namHoc) {
  try {
    const inputs = [
      { name: 'idCb', type: sql.NVarChar(100), value: String(idCb) }
    ];

    let whereClause = 'tg.ID_cb = @idCb';
    if (hocKy) {
      inputs.push({ name: 'hocKy', type: sql.Int, value: parseInt(hocKy, 10) });
      whereClause += ' AND tg.Hoc_ky = @hocKy';
    }
    if (namHoc) {
      inputs.push({ name: 'namHocPattern', type: sql.NVarChar(50), value: `%${namHoc}%` });
      whereClause += ' AND tg.Nam_hoc LIKE @namHocPattern';
    }

    const officialQuery = `
      SELECT 
        tg.ID,
        tg.ID_lop_tc,
        tg.ID_cb,
        COALESCE(tg.Ten_mon, mh.Ten_mon, ltc.Ten_lop_hp) AS Ten_mon,
        COALESCE(tg.Ma_lop_hp, ltc.Ten_lop_hp, mh.Ky_hieu) AS Ma_lop_hp,
        COALESCE(tg.So_tin_chi, mtc.So_tin_chi, 0) AS So_tin_chi,
        COALESCE(tg.So_sv, 0) AS So_sv,
        COALESCE(tg.Tong_tiet_da_xep_lich, 0) AS Tong_tiet_da_xep_lich,
        COALESCE(tg.So_gio_quy_doi, tg.Tong_tiet_da_xep_lich, 0) AS So_gio_quy_doi,
        ISNULL(tg.hesolopdong, 1) AS hesolopdong,
        ISNULL(tg.hesoChucDanh, 1) AS hesoChucDanh,
        ISNULL(tg.hesoTH, 1) AS hesoTH,
        ISNULL(tg.hesoCLC, 1) AS hesoCLC,
        ISNULL(tg.hesoDuongXa, 1) AS hesoDuongXa,
        ISNULL(tg.hesoKhacLT, 1) AS hesoKhacLT,
        ISNULL(tg.hesoKhacTH, 1) AS hesoKhacTH,
        tg.CheckDuyet,
        tg.Date_duyet,
        tg.CheckDuyetKhoa,
        tg.Date_duyetKhoa,
        tg.CheckDuyetBM,
        tg.Date_duyetBM,
        tg.CB_xac_nhan,
        tg.Date_CB_xac_nhan,
        tg.Ghi_chu,
        tg.BoMon_phanhoi,
        tg.Khoa_phanhoi,
        tg.DaoTao_phanhoi,
        tg.Hoc_ky,
        tg.Nam_hoc,
        1 AS isOfficial
      FROM TG_Sukien_TC_DuyetTienGiang tg
      LEFT JOIN PLAN_LopTinChi_TC ltc ON tg.ID_lop_tc = ltc.ID_lop_tc
      LEFT JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
      LEFT JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
      WHERE ${whereClause}
      ORDER BY tg.Hoc_ky DESC, tg.ID_lop_tc`;

    const officialRes = await safeQuery(pool, officialQuery, inputs, { username: 'lecturer-teaching-payment' });

    if (officialRes.recordset && officialRes.recordset.length > 0) {
      return officialRes.recordset;
    }

    // Fallback: Nếu kỳ này chưa có quyết toán trong TG_Sukien_TC_DuyetTienGiang, thống kê từ TKB thực tế
    const fallbackInputs = [
      { name: 'idCb', type: sql.NVarChar(100), value: String(idCb) }
    ];
    let fallbackWhere = 'COALESCE(sk.ID_cb, ltc.ID_cb) = @idCb AND ISNULL(ltc.Huy_lop, 0) = 0';
    if (hocKy && namHoc) {
      const kyDangKys = await findAllKyDangKy(pool, hocKy, namHoc, 'ALL');
      if (kyDangKys.length > 0) {
        fallbackWhere += ` AND mtc.Ky_dang_ky IN (${kyDangKys.join(',')})`;
      }
    }

    const fallbackQuery = `
      SELECT 
        ltc.ID_lop_tc,
        @idCb AS ID_cb,
        mh.Ten_mon,
        ltc.Ten_lop_hp AS Ma_lop_hp,
        ISNULL(mtc.So_tin_chi, 0) AS So_tin_chi,
        (SELECT COUNT(DISTINCT ds.ID_sv) FROM STU_DanhSachLopTinChi ds WHERE ds.ID_lop_tc = ltc.ID_lop_tc AND ISNULL(ds.Huy_dang_ky, 0) = 0) AS So_sv,
        SUM(ISNULL(sk.So_tiet, 0)) AS Tong_tiet_da_xep_lich,
        SUM(ISNULL(sk.So_tiet, 0)) AS So_gio_quy_doi,
        1 AS hesolopdong,
        1 AS hesoChucDanh,
        1 AS hesoTH,
        1 AS hesoCLC,
        1 AS hesoDuongXa,
        1 AS hesoKhacLT,
        1 AS hesoKhacTH,
        0 AS CheckDuyet,
        NULL AS Date_duyet,
        0 AS CheckDuyetKhoa,
        NULL AS Date_duyetKhoa,
        0 AS CheckDuyetBM,
        NULL AS Date_duyetBM,
        0 AS CB_xac_nhan,
        NULL AS Date_CB_xac_nhan,
        N'Ước tính theo thời khóa biểu thực tế (Chưa có quyết toán đợt duyệt từ Phòng Đào tạo)' AS Ghi_chu,
        NULL AS BoMon_phanhoi,
        NULL AS Khoa_phanhoi,
        NULL AS DaoTao_phanhoi,
        ${hocKy ? parseInt(hocKy, 10) : 1} AS Hoc_ky,
        '${namHoc || ''}' AS Nam_hoc,
        0 AS isOfficial
      FROM PLAN_LopTinChi_TC ltc
      JOIN PLAN_SukiensTinChi_TC sk ON sk.ID_lop_tc = ltc.ID_lop_tc
      JOIN PLAN_MonTinChi_TC mtc ON ltc.ID_mon_tc = mtc.ID_mon_tc
      JOIN dmMonHoc mh ON mtc.ID_mon = mh.ID_mon
      WHERE ${fallbackWhere}
      GROUP BY ltc.ID_lop_tc, mh.Ten_mon, ltc.Ten_lop_hp, mtc.So_tin_chi
      ORDER BY mh.Ten_mon`;

    const fallbackRes = await safeQuery(pool, fallbackQuery, fallbackInputs, { username: 'lecturer-payment-estimate' });
    return fallbackRes.recordset || [];
  } catch (e) {
    console.error('❌ [tuafQueries] getLecturerTeachingPayment error:', e.message);
    return [];
  }
}

/**
 * Lấy toàn bộ tổng hợp thanh toán giảng dạy theo Năm học (gồm HK1, HK2, Công việc khác & Quyết toán)
 * Tích hợp trực tiếp 3 Stored Procedures chính thức của cổng Giảng viên TUAF
 */
async function getLecturerYearlyTeachingSummary(pool, idCb, schoolYear = '2025-2026') {
  try {
    const formattedId = String(idCb).trim();

    // 1. Lấy dữ liệu tổng hợp vượt giờ / quyết toán năm từ p_KLGD_TongHopVuotGio_Get
    let tongHopRow = null;
    try {
      const thReq = pool.request()
        .input('IdCanBo', sql.NVarChar(50), formattedId)
        .input('NamHoc', sql.NVarChar(50), schoolYear)
        .input('IdDonVi', sql.Int, null)
        .input('Start', sql.Int, 0)
        .input('Length', sql.Int, 10)
        .output('recordsTotal', sql.Int, 0);
      const thRes = await thReq.execute('p_KLGD_TongHopVuotGio_Get');
      if (thRes.recordset && thRes.recordset.length > 0) {
        tongHopRow = thRes.recordset[0];
      }
    } catch (errTh) {
      console.warn('⚠️ [tuafQueries] p_KLGD_TongHopVuotGio_Get error:', errTh.message);
    }

    // 2. Lấy chi tiết các lớp học phần giảng dạy trong năm từ p_KLGD_ThongTinGioGiang_Get
    let rawClasses = [];
    try {
      const teachReq = pool.request()
        .input('HocKy', sql.Int, 0) // 0: Lấy cả HK1 và HK2
        .input('NamHoc', sql.NVarChar(50), schoolYear)
        .input('DotHoc', sql.Int, 0)
        .input('IdCanBo', sql.NVarChar(50), formattedId)
        .input('IdHe', sql.Int, null)
        .input('Start', sql.Int, 0)
        .input('Length', sql.Int, 200)
        .output('recordsTotal', sql.Int, 0);
      const teachRes = await teachReq.execute('p_KLGD_ThongTinGioGiang_Get');
      if (teachRes.recordset && teachRes.recordset.length > 0) {
        rawClasses = teachRes.recordset;
      }
    } catch (errTeach) {
      console.warn('⚠️ [tuafQueries] p_KLGD_ThongTinGioGiang_Get error:', errTeach.message);
    }

    // 3. Lấy chi tiết công việc khác từ p_KLGD_DuyetCongViecKhac_Get
    let rawOtherTasks = [];
    try {
      const cvkReq = pool.request()
        .input('IdCanBo', sql.NVarChar(50), formattedId)
        .input('HocKy', sql.Int, 0)
        .input('NamHoc', sql.NVarChar(50), schoolYear)
        .input('TenCV', sql.NVarChar(50), null)
        .input('LoaiCV', sql.NVarChar(50), null)
        .input('Start', sql.Int, 0)
        .input('Length', sql.Int, 100)
        .output('recordsTotal', sql.Int, 0);
      const cvkRes = await cvkReq.execute('p_KLGD_DuyetCongViecKhac_Get');
      if (cvkRes.recordset && cvkRes.recordset.length > 0) {
        rawOtherTasks = cvkRes.recordset;
      }
    } catch (errCvk) {
      console.warn('⚠️ [tuafQueries] p_KLGD_DuyetCongViecKhac_Get error:', errCvk.message);
    }

    // Nếu chưa có lớp trong bảng duyệt chính thức của năm đó, kích hoạt Fallback từ TKB
    let isOfficial = true;
    if (rawClasses.length === 0) {
      isOfficial = false;
      const hk1ClassesFallback = await getLecturerTeachingPayment(pool, formattedId, 1, schoolYear);
      const hk2ClassesFallback = await getLecturerTeachingPayment(pool, formattedId, 2, schoolYear);
      rawClasses = [
        ...hk1ClassesFallback.map(c => ({
          IdLopTC: c.ID_lop_tc,
          KyHieu: c.Ma_lop_hp,
          TenLop: c.Ten_mon,
          TenLopHP: c.Ma_lop_hp,
          HocKy: 1,
          NamHoc: schoolYear,
          SoTinChi: c.So_tin_chi,
          SoSinhVien: c.So_sv,
          TongTietDaXepLich: c.Tong_tiet_da_xep_lich,
          SoGioQuyDoi: c.So_gio_quy_doi,
          HeSoSiSo: c.hesolopdong || 1,
          Level: c.CheckDuyet ? 3 : 0,
          LoaiLop: 'Lý thuyết'
        })),
        ...hk2ClassesFallback.map(c => ({
          IdLopTC: c.ID_lop_tc,
          KyHieu: c.Ma_lop_hp,
          TenLop: c.Ten_mon,
          TenLopHP: c.Ma_lop_hp,
          HocKy: 2,
          NamHoc: schoolYear,
          SoTinChi: c.So_tin_chi,
          SoSinhVien: c.So_sv,
          TongTietDaXepLich: c.Tong_tiet_da_xep_lich,
          SoGioQuyDoi: c.So_gio_quy_doi,
          HeSoSiSo: c.hesolopdong || 1,
          Level: c.CheckDuyet ? 3 : 0,
          LoaiLop: 'Lý thuyết'
        }))
      ];
    }

    // Chuẩn hóa danh sách lớp học phần
    const formatClassItem = (c) => {
      const level = Number(c.Level) || 0;
      let statusText = 'Chưa duyệt';
      if (level >= 3) statusText = 'Đào tạo đã duyệt';
      else if (level === 2) statusText = 'Khoa đã duyệt';
      else if (level === 1) statusText = 'Bộ môn đã duyệt';

      return {
        id: c.ID || c.IdLopTC || Math.random().toString(),
        idLopTc: c.IdLopTC,
        courseCode: c.KyHieu || '',
        courseName: c.TenLop || c.TenMon || 'Học phần',
        classCode: c.TenLopHP || c.TenLop || '',
        credits: Number(c.SoTinChi) || 0,
        studentCount: Number(c.SoSinhVien) || 0,
        scheduledPeriods: Number(c.TongTietDaXepLich) || Number(c.TongTietDaXepLG) || 0,
        convertedHours: Number(c.SoGioQuyDoi) || 0,
        classCoefficient: Number(c.HeSoSiSo) || 1,
        courseCoefficient: Number(c.He_so_mon) || 1,
        educationType: c.TenHe || '',
        classType: c.LoaiLop || 'Lý thuyết',
        semester: Number(c.HocKy) || 1,
        schoolYear: c.NamHoc || schoolYear,
        approvalLevel: level,
        approvalStatusText: statusText,
        feedback: c.NoiDung || null
      };
    };

    const formattedClasses = rawClasses.map(formatClassItem);

    // Tách bạch theo Học kỳ 1 và Học kỳ 2
    const semester1Classes = formattedClasses.filter(c => c.semester === 1);
    const semester2Classes = formattedClasses.filter(c => c.semester === 2);
    const otherSemesterClasses = formattedClasses.filter(c => c.semester !== 1 && c.semester !== 2);

    const calcGroupSummary = (arr) => ({
      totalClasses: arr.length,
      totalCredits: arr.reduce((sum, item) => sum + item.credits, 0),
      totalPeriods: Math.round(arr.reduce((sum, item) => sum + item.scheduledPeriods, 0) * 10) / 10,
      totalConvertedHours: Math.round(arr.reduce((sum, item) => sum + item.convertedHours, 0) * 100) / 100
    });

    const summaryHK1 = calcGroupSummary(semester1Classes);
    const summaryHK2 = calcGroupSummary(semester2Classes);

    // Chuẩn hóa công việc khác
    const formattedOtherTasks = rawOtherTasks.map((t) => {
      const level = Number(t.Level) || 0;
      return {
        id: t.Id || Math.random().toString(),
        taskName: t.TenCongViec || 'Công việc chuyên môn',
        taskType: t.LoaiCongViec || 'Hoạt động đào tạo',
        semester: Number(t.HocKy) || 1,
        schoolYear: t.NamHoc || schoolYear,
        studentCount: Number(t.SoSinhVien) || 0,
        unit: t.DonViTinh || 'Giờ',
        baseHours: Math.round((Number(t.GioGoc) || 0) * 100) / 100,
        coefficient: Number(t.HeSo) || 1,
        convertedHours: Math.round((Number(t.GioQuyDoi) || 0) * 100) / 100,
        approvalLevel: level,
        approvalStatusText: level >= 2 ? 'Đã duyệt' : 'Chờ duyệt',
        createdDate: t.strCreatedDate || ''
      };
    });

    // 4. Xây dựng Bảng Quyết Toán Năm Học (Cộng trừ tất cả để ra con số cuối cùng)
    const totalTeachingHours = Math.round((summaryHK1.totalConvertedHours + summaryHK2.totalConvertedHours + 
      otherSemesterClasses.reduce((s, c) => s + c.convertedHours, 0)) * 100) / 100;
    const totalOtherTaskHours = Math.round(formattedOtherTasks.reduce((s, t) => s + t.convertedHours, 0) * 100) / 100;

    let standardHours = 300;
    let exemptHours = 0;
    let exemptPositionHours = 0;
    let exemptMaternityHours = 0;
    let homeroomHours = 0;
    let excessHours = 0;
    let unitPrice = 50000;
    let lecturerTitle = '';
    let academicDegree = '';
    let position = '';
    let department = '';

    if (tongHopRow) {
      standardHours = Number(tongHopRow.GioGDChuan) || 300;
      exemptPositionHours = Number(tongHopRow.SoGioGiamChucVu) || 0;
      exemptMaternityHours = Number(tongHopRow.GioThaiSan) || 0;
      homeroomHours = Number(tongHopRow.GioGVCN) || 0;
      exemptHours = Number(tongHopRow.SoGioDuocGiam) || (exemptPositionHours + exemptMaternityHours + homeroomHours);
      excessHours = Number(tongHopRow.SoGioVuot) || 0;
      unitPrice = Number(tongHopRow.DonGia || tongHopRow.DonGiaDaoTao) || 50000;
      lecturerTitle = tongHopRow.ChucDanh || '';
      academicDegree = tongHopRow.TrinhDo || '';
      position = tongHopRow.ChucVu || '';
      department = tongHopRow.TenDonVi || tongHopRow.Ten_khoa || '';
    } else {
      // Tính toán công thức chuẩn: (Tổng dạy + CV khác) - (Định mức chuẩn - Miễn giảm)
      excessHours = Math.round(((totalTeachingHours + totalOtherTaskHours) - (standardHours - exemptHours)) * 100) / 100;
    }

    const totalPerformedHours = Math.round((totalTeachingHours + totalOtherTaskHours) * 100) / 100;
    const requiredHoursAfterExempt = Math.max(0, Math.round((standardHours - exemptHours) * 100) / 100);
    const estimatedAmount = Math.max(0, Math.round(excessHours * unitPrice));

    const finalSummary = {
      schoolYear,
      isOfficial: isOfficial && (tongHopRow !== null),
      lecturer: {
        name: tongHopRow ? tongHopRow.HoTen : '',
        code: tongHopRow ? tongHopRow.MaCB : '',
        title: lecturerTitle,
        degree: academicDegree,
        position,
        department
      },
      // Các chỉ số quyết toán tài chính (cộng trừ để ra con số cuối cùng)
      settlement: {
        standardHours,              // Định mức giờ giảng chuẩn (A)
        exemptHours,                // Số giờ được miễn giảm (B)
        exemptBreakdown: {
          position: exemptPositionHours,
          maternity: exemptMaternityHours,
          homeroom: homeroomHours
        },
        requiredHoursAfterExempt,   // Định mức phải thực hiện sau giảm (A - B)
        totalTeachingHours,         // Khối lượng giờ giảng dạy thực hiện (C = HK1 + HK2)
        totalOtherTaskHours,        // Khối lượng giờ công việc khác thực hiện (D)
        totalPerformedHours,        // Tổng giờ thực hiện cả năm (E = C + D)
        excessHours,                // Số giờ vượt định mức đề nghị thanh toán (F = E - (A - B))
        unitPrice,                  // Đơn giá thù lao (VNĐ/giờ)
        estimatedAmount,            // Thành tiền dự kiến (F * đơn giá)
        canPayment: excessHours > 0
      }
    };

    return {
      schoolYear,
      summary: finalSummary,
      teaching: {
        semester1: {
          summary: summaryHK1,
          classes: semester1Classes
        },
        semester2: {
          summary: summaryHK2,
          classes: semester2Classes
        },
        otherSemesters: otherSemesterClasses
      },
      otherTasks: {
        totalTasks: formattedOtherTasks.length,
        totalConvertedHours: totalOtherTaskHours,
        tasks: formattedOtherTasks
      }
    };
  } catch (err) {
    console.error('❌ [tuafQueries] getLecturerYearlyTeachingSummary error:', err.message);
    throw err;
  }
}

// ═══════════════════════════════════════
// ĐỐI TƯỢNG NHẬN THÔNG BÁO (Admin gửi theo Khóa / Lớp hành chính)
// ═══════════════════════════════════════

/** Tạo danh sách tham số @p0,@p1... cho mệnh đề IN (giá trị luôn đi qua parameter) */
function buildInParams(prefix, values, type) {
  const inputs = values.map((value, i) => ({ name: `${prefix}${i}`, type, value }));
  return { placeholders: inputs.map(p => `@${p.name}`).join(','), inputs };
}

/** Các Khóa đang có sinh viên đang học (Trang_thai = 0) */
async function getActiveCohorts(pool) {
  const result = await safeQuery(pool,
    `SELECT l.Khoa_hoc AS cohort, COUNT(DISTINCT ds.ID_sv) AS studentCount
     FROM STU_Lop l
     JOIN STU_DanhSach ds ON ds.ID_lop = l.ID_lop AND ISNULL(ds.Trang_thai, 0) = 0
     WHERE l.Khoa_hoc IS NOT NULL AND l.Khoa_hoc > 0
     GROUP BY l.Khoa_hoc
     ORDER BY l.Khoa_hoc DESC`,
    [],
    { username: 'admin-announcement' }
  );
  return result.recordset.map(r => ({ cohort: Number(r.cohort), studentCount: Number(r.studentCount) || 0 }));
}

/** Tìm lớp hành chính theo mã/tên lớp (tối đa 30 lớp) */
async function searchAdminClasses(pool, keyword) {
  const result = await safeQuery(pool,
    `SELECT TOP 30 l.ID_lop AS idLop, LTRIM(RTRIM(COALESCE(l.Ma_lop, ''))) AS classCode,
            LTRIM(RTRIM(COALESCE(l.Ten_lop, ''))) AS className, l.Khoa_hoc AS cohort,
            (SELECT COUNT(*) FROM STU_DanhSach ds WHERE ds.ID_lop = l.ID_lop AND ISNULL(ds.Trang_thai, 0) = 0) AS activeStudents
     FROM STU_Lop l
     WHERE l.Ma_lop LIKE @kw OR l.Ten_lop LIKE @kw
     ORDER BY l.Khoa_hoc DESC, l.Ten_lop`,
    [{ name: 'kw', type: sql.NVarChar(60), value: `%${keyword}%` }],
    { username: 'admin-announcement' }
  );
  return result.recordset.map(r => ({ ...r, idLop: Number(r.idLop), cohort: r.cohort == null ? null : Number(r.cohort), activeStudents: Number(r.activeStudents) || 0 }));
}

/** Nhãn hiển thị của các lớp hành chính theo ID_lop */
async function getAdminClassesByIds(pool, classIds) {
  if (!classIds.length) return [];
  const { placeholders, inputs } = buildInParams('lop', classIds, sql.Int);
  const result = await safeQuery(pool,
    `SELECT ID_lop AS idLop, LTRIM(RTRIM(COALESCE(Ten_lop, Ma_lop, ''))) AS className
     FROM STU_Lop WHERE ID_lop IN (${placeholders})`,
    inputs,
    { username: 'admin-announcement' }
  );
  return result.recordset.map(r => ({ idLop: Number(r.idLop), className: r.className }));
}

/**
 * Mã sinh viên ĐANG HỌC (Trang_thai = 0) thuộc các Khóa hoặc các lớp hành chính.
 * @param {{ cohorts?: number[], classIds?: number[] }} filter — đã được kiểm tra hợp lệ ở tầng trên
 * @returns {Promise<string[]>}
 */
async function getActiveStudentCodes(pool, { cohorts = [], classIds = [] } = {}) {
  let where;
  let inputs;
  if (cohorts.length) {
    const p = buildInParams('kh', cohorts, sql.Int);
    where = `l.Khoa_hoc IN (${p.placeholders})`;
    inputs = p.inputs;
  } else if (classIds.length) {
    const p = buildInParams('lop', classIds, sql.Int);
    where = `l.ID_lop IN (${p.placeholders})`;
    inputs = p.inputs;
  } else {
    return [];
  }
  const result = await safeQuery(pool,
    `SELECT DISTINCT LTRIM(RTRIM(sv.Ma_sv)) AS maSv
     FROM STU_DanhSach ds
     JOIN STU_Lop l ON ds.ID_lop = l.ID_lop
     JOIN STU_HoSoSinhVien sv ON ds.ID_sv = sv.ID_sv
     WHERE ISNULL(ds.Trang_thai, 0) = 0 AND sv.Ma_sv IS NOT NULL AND ${where}`,
    inputs,
    { username: 'admin-announcement' }
  );
  return result.recordset.map(r => r.maSv).filter(Boolean);
}

module.exports = {
  getActiveCohorts,
  searchAdminClasses,
  getAdminClassesByIds,
  getActiveStudentCodes,
  findStudentId,
  getStudentInfo,
  findLecturerId,
  getCurrentTerm,
  findKyDangKy,
  findAllKyDangKy,
  getStudentSchedule,
  getStudentExams,
  getStudentGrades,
  getAllStudentGrades,
  getStudentFinance,
  getAllStudentFinance,
  getStudentExemptions,
  getStudentFinanceSummaryByTerm,
  getStudentCumulativeFinance,
  getStudentNamVietFinance,
  getSchoolNews,
  getStudentDRL,
  getStudentCurriculum,
  getStudentCurriculumSummary,
  getLecturerSchedule,
  getLecturerExams,
  getLecturerTeachingPayment,
  getLecturerYearlyTeachingSummary,
  getStudentSurveyedCourses,
  getExemptCourseIds,
  isSurveyActive,
  getStudentGradesWithSurvey,
  bulkSchedules,
  bulkExams,
  bulkGrades,
  bulkFinance,
  bulkDRL,
  getCurriculumFilters,
  getCohorts,
  getMajorsByCohort,
  getClassesByCurriculum,
  getClassStudents,
  getClassCourseMetadata,
  getHomeroomClasses,
  isHomeroomOf,
  isTeachingClass,
  getHomeroomStudentsRegistration,
  getHomeroomStudentsBasic,
  findStudentInClass,
  getClassReceipts,
  getClassExemptions,
  getClassFinanceSummaryByTerm,
  parseNamVietBalance,
  getInspectorClassesByDate,
  getInspectorExamRoomsByDate,
  getExamRoomCandidates,
  isAuthorizedForExamRoom,
  getLecturerContactByIdCb
};

