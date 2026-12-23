/**
 * Dịch vụ Đồng bộ bộ câu hỏi & danh mục từ CSDL TUAF (ESS_TUAF_NEW_2 — CHỈ ĐỌC)
 * + Import bộ câu hỏi từ file JSON/CSV vào PostgreSQL
 * + Tra cứu chính xác hồ sơ Hệ đào tạo (Đại học vs Sau đại học) & vai trò (GV vs CBVC) của người dùng
 */
const { sequelize } = require('../config/db');
const SurveyTemplate = require('../models/SurveyTemplate');
const SurveyQuestion = require('../models/SurveyQuestion');
const { sql } = require('./namvietConnector');
const {
  DEFAULT_LIKERT_5_OPTIONS,
  classifyEducationLevel,
  mapQldgLoaiToMetadata,
  parseImportedTemplatePayload
} = require('../utils/surveyRules');

/**
 * Đọc toàn bộ 9 loại phiếu + câu hỏi + phương án trả lời từ QLDG_* (SQL Server TUAF — chỉ đọc)
 */
async function fetchQldgTemplatesFromTuaf(pool) {
  const [loaiRes, cauHoiRes, mapRes, tieuDeRes, subRes] = await Promise.all([
    pool.request().query(`SELECT * FROM QLDG_LoaiDanhGia ORDER BY ID`),
    pool.request().query(`
      SELECT ID, Ky_hieu, QLDG_LoaiDanhGia_ID, Cau_hoi, QLDG_LoaiTraLoi_ID,
             STT_cap, STT, isActive, isGhiRo, isTinhDiem
      FROM QLDG_CauHoi
      WHERE ISNULL(isActive, 1) = 1
      ORDER BY QLDG_LoaiDanhGia_ID, TRY_CAST(STT AS INT), ID
    `),
    pool.request().query(`SELECT QLDG_TieuDe_ID, QLDG_CauHoi_ID FROM QLDG_TieuDe_CauHoi`),
    pool.request().query(`SELECT ID, QLDG_LoaiDanhGia_ID, Ky_hieu, Tieu_de FROM QLDG_TieuDe WHERE ISNULL(isActive, 1) = 1`),
    pool.request().query(`SELECT ID, QLDG_LoaiTraLoi_ID, STT_cap, Noi_dung, Diem_tra_loi FROM QLDG_LoaiTraLoi_Sub ORDER BY QLDG_LoaiTraLoi_ID, STT_cap, ID`)
  ]);

  const tieuDeById = new Map(tieuDeRes.recordset.map((t) => [t.ID, t]));
  const tieuDeByCauHoi = new Map();
  for (const m of mapRes.recordset) {
    if (!tieuDeByCauHoi.has(m.QLDG_CauHoi_ID) && tieuDeById.has(m.QLDG_TieuDe_ID)) {
      tieuDeByCauHoi.set(m.QLDG_CauHoi_ID, tieuDeById.get(m.QLDG_TieuDe_ID));
    }
  }

  const optionsByKey = new Map();
  for (const s of subRes.recordset) {
    const key = `${s.QLDG_LoaiTraLoi_ID}|${s.STT_cap}`;
    if (!optionsByKey.has(key)) optionsByKey.set(key, []);
    const list = optionsByKey.get(key);
    const idx = list.length + 1;
    list.push({
      value: String(idx),
      label: String(s.Noi_dung || '').trim(),
      score: s.Diem_tra_loi != null && Number.isFinite(Number(s.Diem_tra_loi)) ? Number(s.Diem_tra_loi) : idx
    });
  }

  const questionsByLoai = new Map();
  for (const q of cauHoiRes.recordset) {
    const lid = Number(q.QLDG_LoaiDanhGia_ID);
    if (!questionsByLoai.has(lid)) questionsByLoai.set(lid, []);
    const list = questionsByLoai.get(lid);
    const td = tieuDeByCauHoi.get(q.ID);
    const loaiTraLoiId = Number(q.QLDG_LoaiTraLoi_ID || 0);
    const opts = optionsByKey.get(`${loaiTraLoiId}|${q.STT_cap}`) || [];

    let questionType = 'likert_5';
    let finalOptions = opts;
    if (loaiTraLoiId === 10) {
      questionType = 'multi_choice';
    } else if (loaiTraLoiId === 0 || (opts.length === 0 && q.isGhiRo)) {
      questionType = 'text';
      finalOptions = [];
    } else if (opts.length === 5) {
      questionType = 'likert_5';
    } else if (opts.length > 0) {
      questionType = 'single_choice';
    } else {
      questionType = 'likert_5';
      finalOptions = DEFAULT_LIKERT_5_OPTIONS;
    }

    list.push({
      sectionCode: td?.Ky_hieu ? String(td.Ky_hieu).trim() : null,
      sectionTitle: td?.Tieu_de ? String(td.Tieu_de).trim() : 'Nội dung khảo sát',
      questionCode: q.Ky_hieu ? String(q.Ky_hieu).trim() : `Q${list.length + 1}`,
      questionText: String(q.Cau_hoi || '').trim(),
      questionType,
      optionsJson: finalOptions,
      isRequired: questionType !== 'text',
      isScored: questionType === 'text' ? false : q.isTinhDiem !== false,
      allowOtherText: Boolean(q.isGhiRo),
      tuafCauHoiId: q.ID,
      sortOrder: list.length + 1
    });
  }

  return loaiRes.recordset.map((loai) => {
    const meta = mapQldgLoaiToMetadata(loai);
    const questions = questionsByLoai.get(Number(loai.ID)) || [];
    return {
      code: `QLDG_${loai.ID}`,
      title: String(loai.Loai_danh_gia || '').trim(),
      description: String(loai.Dien_giai || '').trim() || null,
      sourceType: 'tuaf_qldg',
      tuafLoaiDanhGiaId: Number(loai.ID),
      audienceType: meta.audienceType,
      educationLevelScope: meta.educationLevelScope,
      scopeType: meta.scopeType,
      metaJson: {
        allowedHeIds: meta.allowedHeIds,
        tuafFlags: {
          Sinh_vien: Boolean(loai.Sinh_vien),
          Giang_vien: Boolean(loai.Giang_vien),
          Can_bo: Boolean(loai.Can_bo),
          isNgoaiTruong: Boolean(loai.isNgoaiTruong),
          IsKhaoSatMonHoc: Boolean(loai.IsKhaoSatMonHoc)
        }
      },
      questions
    };
  });
}

/**
 * Đồng bộ toàn bộ bộ câu hỏi QLDG từ SQL Server TUAF vào bảng PostgreSQL SurveyTemplates & SurveyQuestions
 */
async function syncQldgTemplatesToPostgres(pool) {
  const templates = await fetchQldgTemplatesFromTuaf(pool);
  let syncedTemplates = 0;
  let syncedQuestions = 0;

  for (const tpl of templates) {
    await sequelize.transaction(async (t) => {
      const [row, created] = await SurveyTemplate.findOrCreate({
        where: { code: tpl.code },
        defaults: {
          code: tpl.code,
          title: tpl.title,
          description: tpl.description,
          sourceType: 'tuaf_qldg',
          tuafLoaiDanhGiaId: tpl.tuafLoaiDanhGiaId,
          audienceType: tpl.audienceType,
          educationLevelScope: tpl.educationLevelScope,
          scopeType: tpl.scopeType,
          isActive: true,
          metaJson: tpl.metaJson
        },
        transaction: t
      });

      if (!created) {
        await row.update(
          {
            title: tpl.title,
            description: tpl.description,
            audienceType: tpl.audienceType,
            educationLevelScope: tpl.educationLevelScope,
            scopeType: tpl.scopeType,
            metaJson: tpl.metaJson
          },
          { transaction: t }
        );
      }

      if (tpl.questions.length > 0) {
        await SurveyQuestion.destroy({ where: { templateId: row.id }, transaction: t });
        await SurveyQuestion.bulkCreate(
          tpl.questions.map((q) => ({ ...q, templateId: row.id })),
          { transaction: t }
        );
        syncedQuestions += tpl.questions.length;
      }
      syncedTemplates += 1;
    });
  }

  return { syncedTemplates, syncedQuestions, templates: templates.map((t) => ({ code: t.code, title: t.title, audienceType: t.audienceType, educationLevelScope: t.educationLevelScope, questionCount: t.questions.length })) };
}

/**
 * Import bộ câu hỏi mới (từ JSON hoặc CSV của thầy/cô) vào PostgreSQL
 */
async function importTemplateToPostgres(payload) {
  const parsed = parseImportedTemplatePayload(payload);
  return sequelize.transaction(async (t) => {
    const [row, created] = await SurveyTemplate.findOrCreate({
      where: { code: parsed.code },
      defaults: {
        code: parsed.code,
        title: parsed.title,
        description: parsed.description,
        sourceType: 'imported',
        audienceType: parsed.audienceType,
        educationLevelScope: parsed.educationLevelScope,
        scopeType: parsed.scopeType,
        isActive: true,
        metaJson: { importedAt: new Date().toISOString() }
      },
      transaction: t
    });

    if (!created) {
      await row.update(
        {
          title: parsed.title,
          description: parsed.description,
          audienceType: parsed.audienceType,
          educationLevelScope: parsed.educationLevelScope,
          scopeType: parsed.scopeType
        },
        { transaction: t }
      );
      await SurveyQuestion.destroy({ where: { templateId: row.id }, transaction: t });
    }

    const createdQuestions = await SurveyQuestion.bulkCreate(
      parsed.questions.map((q) => ({ ...q, templateId: row.id })),
      { transaction: t }
    );

    return {
      template: row,
      questionCount: createdQuestions.length
    };
  });
}

/**
 * Đọc danh mục các đơn vị phục vụ (Phòng ban chức năng, Trung tâm, Viện, Khoa) từ HR_DM_DONVIQUANLY (chỉ đọc)
 */
async function fetchSupportUnitsFromTuaf(pool, { onlySupportDepartments = false } = {}) {
  const res = await pool.request().query(`
    SELECT ID_dv, Ma_dv, Ten_dv, ID_dv_cha
    FROM HR_DM_DONVIQUANLY
    WHERE ISNULL(IsDelete, 0) = 0 AND ID_dv > 3
    ORDER BY Ten_dv
  `);

  let rows = res.recordset.map((r) => ({
    idDv: r.ID_dv,
    code: String(r.Ma_dv || '').trim(),
    name: String(r.Ten_dv || '').trim(),
    isSupportUnit: /phòng|trung tâm|thư viện|trạm|ban|văn phòng/i.test(String(r.Ten_dv || ''))
  }));

  if (onlySupportDepartments) {
    rows = rows.filter((r) => r.isSupportUnit);
  }
  return rows;
}

/**
 * Đọc danh sách Hệ đào tạo chính thức từ dmHe (để Admin lọc đúng Hệ khi mở đợt khảo sát)
 */
async function fetchEducationSystemsFromTuaf(pool) {
  const res = await pool.request().query(`
    SELECT ID_he, Ma_he, Ten_he, isDoi_tuong_SDH, NghienCuuSinh
    FROM dmHe
    ORDER BY ID_he
  `);
  return res.recordset.map((h) => ({
    heId: h.ID_he,
    heCode: String(h.Ma_he || '').trim(),
    heName: String(h.Ten_he || '').trim(),
    educationLevel: classifyEducationLevel(h)
  }));
}

/**
 * Tra cứu chính xác hồ sơ phân loại khảo sát cho 1 user (Hệ ĐH vs SĐH, Khóa, Lớp, Khoa, GV vs CBVC)
 */
async function resolveUserSurveyProfile(pool, user) {
  const base = {
    userId: user.id,
    username: user.username,
    fullName: user.fullName || user.username,
    role: user.role,
    studentClass: user.className || '',
    facultyName: user.department || '',
    heId: null,
    heCode: '',
    heName: '',
    educationLevel: user.role === 'student' ? 'undergraduate' : 'staff',
    cohort: null,
    isGraduating: false,
    isGiangVien: user.role === 'lecturer'
  };

  if (!pool || !user.tuafStudentId) return base;

  try {
    if (user.role === 'student') {
      const res = await pool.request()
        .input('idSv', sql.NVarChar(100), String(user.tuafStudentId))
        .query(`
          SELECT TOP 1
            l.ID_lop, l.Ten_lop, l.Khoa_hoc, l.ID_he,
            h.Ma_he, h.Ten_he, h.isDoi_tuong_SDH, h.NghienCuuSinh,
            k.Ten_khoa,
            ds.Trang_thai,
            ct.So_ky_hoc,
            l.Nien_khoa
          FROM STU_DanhSach ds
          JOIN STU_Lop l ON ds.ID_lop = l.ID_lop
          LEFT JOIN dmHe h ON l.ID_he = h.ID_he
          LEFT JOIN dmKhoa k ON l.ID_khoa = k.ID_khoa
          LEFT JOIN PLAN_ChuongTrinhDaoTao ct ON COALESCE(NULLIF(ds.ID_dt_sv, 0), l.ID_dt) = ct.ID_dt
          WHERE ds.ID_sv = @idSv
          ORDER BY ds.Trang_thai ASC
        `);

      const row = res.recordset[0];
      if (row) {
        const eduLevel = classifyEducationLevel(row);
        const nowYear = new Date().getFullYear();
        let isGraduating = false;
        const nkMatch = String(row.Nien_khoa || '').match(/(\d{4})\s*-\s*(\d{4})/);
        if (nkMatch) {
          const endYear = Number(nkMatch[2]);
          if (endYear <= nowYear + 1) isGraduating = true;
        }
        return {
          ...base,
          idLop: row.ID_lop,
          studentClass: row.Ten_lop || base.studentClass,
          facultyName: row.Ten_khoa || base.facultyName,
          heId: row.ID_he != null ? Number(row.ID_he) : null,
          heCode: String(row.Ma_he || '').trim(),
          heName: String(row.Ten_he || '').trim(),
          educationLevel: eduLevel,
          cohort: row.Khoa_hoc != null ? Number(row.Khoa_hoc) : null,
          isGraduating
        };
      }
    } else if (user.role === 'lecturer') {
      const res = await pool.request()
        .input('idCb', sql.UniqueIdentifier, user.tuafStudentId)
        .query(`
          SELECT TOP 1 ll.ID_cb, ll.isGiangVien, ll.ID_dv, dv.Ten_dv
          FROM HR_LYLICH ll
          LEFT JOIN HR_DM_DONVIQUANLY dv ON ll.ID_dv = dv.ID_dv
          WHERE ll.ID_cb = @idCb
        `);
      const row = res.recordset[0];
      if (row) {
        return {
          ...base,
          isGiangVien: row.isGiangVien !== false && row.isGiangVien !== 0,
          idDv: row.ID_dv || null,
          facultyName: row.Ten_dv || base.facultyName
        };
      }
    }
  } catch (e) {
    console.warn('⚠️ [SurveySync] Không đọc được profile khảo sát từ TUAF DB:', e.message);
  }

  return base;
}

module.exports = {
  fetchQldgTemplatesFromTuaf,
  syncQldgTemplatesToPostgres,
  importTemplateToPostgres,
  fetchSupportUnitsFromTuaf,
  fetchEducationSystemsFromTuaf,
  resolveUserSurveyProfile
};
