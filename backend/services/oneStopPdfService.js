const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { UPLOAD_ROOT } = require('../utils/oneStopHelpers');
const { escapeHtml } = require('./emailReportService');
const { resolveFormTemplate } = require('./oneStopFormTemplates');

/**
 * Tạo tệp PDF chuẩn (PDF 1.4 tối giản) hoặc lưu văn bản chứng nhận điện tử kèm mã QR xác thực
 * để sinh viên có thể tải trực tiếp trên Mobile App & đối chiếu tại cổng /verify/:verifyQrCode
 */
function generateSimpleCertificatePdf({
  requestCode,
  verifyQrCode,
  serviceName,
  studentFullName,
  studentUsername,
  studentClass,
  department,
  issuedAt = new Date(),
  staffNote = '',
  baseUrl = 'https://scheduler.tuaf.edu.vn',
} = {}) {
  const verifyUrl = `${baseUrl.replace(/\/+$/, '')}/verify/${encodeURIComponent(
    verifyQrCode || ''
  )}`;
  const dateStr = new Date(issuedAt).toLocaleDateString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
  });

  // Chuyển chuỗi tiếng Việt sang ASCII an toàn cho nội dung PDF cơ bản, đồng thời đính kèm link xác thực QR
  const toAscii = (str) =>
    String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[()\\]/g, '');

  const lines = [
    'TRUONG DAI HOC NONG LAM THAI NGUYEN (TUAF)',
    'HE THONG HANH CHINH MOT CUA SO - VAN BAN DIEN TU',
    '------------------------------------------------------------',
    `Ma ho so: ${toAscii(requestCode)}`,
    `Thu tuc: ${toAscii(serviceName)}`,
    `Don vi cap: ${toAscii(department)}`,
    `Ho va ten: ${toAscii(studentFullName)}`,
    `Ma sinh vien / CCCD: ${toAscii(studentUsername || 'Cuu sinh vien')}`,
    `Lop / Nganh: ${toAscii(studentClass || 'TUAF')}`,
    `Ngay cap: ${toAscii(dateStr)}`,
    staffNote ? `Ghi chu: ${toAscii(staffNote)}` : '',
    '------------------------------------------------------------',
    `Ma xac thuc QR: ${toAscii(verifyQrCode)}`,
    `Tra cuu tinh phap ly truc tuyen tai:`,
    verifyUrl,
  ].filter(Boolean);

  const textOps = lines
    .map((line, idx) => {
      const y = 760 - idx * 24;
      const font = idx < 2 ? '/F1 13 Tf' : '/F1 11 Tf';
      return `BT ${font} 50 ${y} Td (${line}) Tj ET`;
    })
    .join('\n');

  const streamContent = `${textOps}\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(
      streamContent,
      'utf8'
    )} >>\nstream\n${streamContent}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${
    objects.length + 1
  } /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  const resultsDir = path.resolve(UPLOAD_ROOT, 'results');
  if (!fs.existsSync(resultsDir)) {
    fs.mkdirSync(resultsDir, { recursive: true });
  }

  const safeName = `cert_${Date.now()}_${crypto.randomUUID()}.pdf`;
  const targetPath = path.resolve(resultsDir, path.basename(safeName));
  if (!targetPath.startsWith(resultsDir + path.sep)) {
    throw new Error('Đường dẫn tạo PDF không hợp lệ!');
  }

  fs.writeFileSync(targetPath, Buffer.from(pdf, 'utf8'), { mode: 0o644 });

  return {
    fileUrl: `/uploads/onegate/results/${safeName}`,
    verifyUrl,
  };
}

/**
 * Render trang HTML Công khai Xác thực Văn bản Điện tử & In Giấy Chứng Nhận (/verify/:verifyQrCode)
 * Mọi biến động đều được escapeHtml() để chống XSS tuyệt đối.
 */
function renderVerificationPageHtml({ request, service, baseUrl = 'https://scheduler.tuaf.edu.vn' } = {}) {
  if (!request) {
    return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Xác thực Văn bản Một cửa — TUAF</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f1f5f9; margin: 0; padding: 24px; display: flex; align-items: center; justify-content: center; min-height: 90vh; }
    .card { max-width: 520px; width: 100%; background: #fff; border-radius: 16px; padding: 32px; text-align: center; box-shadow: 0 10px 30px rgba(0,0,0,0.08); border-top: 6px solid #dc2626; }
    h1 { color: #dc2626; font-size: 20px; margin-bottom: 12px; }
    p { color: #475569; font-size: 14px; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <h1>❌ KHÔNG TÌM THẤY VĂN BẢN XÁC THỰC</h1>
    <p>Mã xác thực QR này không tồn tại trên Hệ thống Hành chính Một cửa Số của Trường Đại học Nông Lâm Thái Nguyên hoặc văn bản đã bị thu hồi.</p>
  </div>
</body>
</html>`;
  }

  const verifyUrl = `${baseUrl.replace(/\/+$/, '')}/verify/${encodeURIComponent(
    request.verifyQrCode || ''
  )}`;
  const qrImgUrl = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(
    verifyUrl
  )}`;
  const issuedDate = request.completedAt
    ? new Date(request.completedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
    : new Date(request.updatedAt || Date.now()).toLocaleString('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
      });

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Xác thực Văn bản #${escapeHtml(request.requestCode)} — TUAF</title>
  <style>
    body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background: #f1f5f9; margin: 0; padding: 20px; color: #1e293b; }
    .wrap { max-width: 720px; margin: 16px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.08); border: 1px solid #e2e8f0; }
    .banner { background: linear-gradient(135deg, #14532d, #166534); color: #fff; padding: 24px; text-align: center; }
    .banner h1 { margin: 0; font-size: 19px; text-transform: uppercase; letter-spacing: 0.5px; }
    .banner p { margin: 6px 0 0; font-size: 13px; opacity: 0.9; }
    .verified-badge { display: inline-flex; align-items: center; gap: 6px; background: #dcfce7; color: #166534; font-weight: 800; font-size: 13px; padding: 6px 16px; border-radius: 999px; margin-top: 14px; }
    .body { padding: 28px; }
    .grid { display: grid; grid-template-columns: 1fr 170px; gap: 20px; align-items: start; }
    @media (max-width: 600px) { .grid { grid-template-columns: 1fr; } }
    .row { padding: 10px 0; border-bottom: 1px dashed #e2e8f0; display: flex; justify-content: space-between; gap: 12px; font-size: 14px; }
    .lbl { color: #64748b; font-weight: 600; }
    .val { color: #0f172a; font-weight: 700; text-align: right; }
    .qr-box { text-align: center; background: #f8fafc; padding: 14px; border-radius: 12px; border: 1px solid #e2e8f0; }
    .qr-box img { width: 140px; height: 140px; display: block; margin: 0 auto 8px; }
    .qr-code-txt { font-family: monospace; font-size: 11px; color: #334155; font-weight: 700; word-break: break-all; }
    .actions { margin-top: 24px; display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }
    .btn { padding: 10px 18px; border-radius: 10px; font-size: 13px; font-weight: 700; text-decoration: none; cursor: pointer; border: none; }
    .btn-primary { background: #166534; color: #fff; }
    .btn-outline { background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; }
    .footer { background: #f8fafc; padding: 16px 24px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; }
    @media print { .actions { display: none; } body { background: #fff; padding: 0; } .wrap { box-shadow: none; border: none; } }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="banner">
      <h1>Trường Đại học Nông Lâm Thái Nguyên</h1>
      <p>CỔNG XÁC THỰC VĂN BẢN ĐIỆN TỬ — HỆ THỐNG MỘT CỬA SỐ</p>
      <div class="verified-badge">✔ VĂN BẢN HỢP LỆ & ĐÃ ĐƯỢC XÁC THỰC BỞI NHÀ TRƯỜNG</div>
    </div>
    <div class="body">
      <div class="grid">
        <div>
          <div class="row"><span class="lbl">Mã hồ sơ:</span><span class="val">${escapeHtml(request.requestCode)}</span></div>
          <div class="row"><span class="lbl">Tên thủ tục / Văn bản:</span><span class="val">${escapeHtml(request.serviceName || service?.name || '')}</span></div>
          <div class="row"><span class="lbl">Đơn vị cấp:</span><span class="val">${escapeHtml(request.assignedDepartment || service?.department || '')}</span></div>
          <div class="row"><span class="lbl">Họ và tên:</span><span class="val">${escapeHtml(request.studentFullName)}</span></div>
          <div class="row"><span class="lbl">Mã SV / Định danh:</span><span class="val">${escapeHtml(request.studentUsername || 'Cựu sinh viên')}</span></div>
          <div class="row"><span class="lbl">Lớp / Ngành học:</span><span class="val">${escapeHtml(request.studentClass || '—')}</span></div>
          <div class="row"><span class="lbl">Ngày cấp / Phê duyệt:</span><span class="val">${escapeHtml(issuedDate)}</span></div>
          <div class="row"><span class="lbl">Cán bộ phê duyệt:</span><span class="val">${escapeHtml(request.assignedStaffName || service?.assigneeName || 'Bộ phận Một cửa TUAF')}</span></div>
          ${
            request.staffNote
              ? `<div class="row"><span class="lbl">Nội dung xác nhận:</span><span class="val">${escapeHtml(request.staffNote)}</span></div>`
              : ''
          }
        </div>
        <div class="qr-box">
          <img src="${escapeHtml(qrImgUrl)}" alt="QR Verify" />
          <div class="qr-code-txt">${escapeHtml(request.verifyQrCode)}</div>
        </div>
      </div>

      <div class="actions">
        ${
          request.resultPdfUrl
            ? `<a class="btn btn-primary" href="${escapeHtml(request.resultPdfUrl)}" download>📥 Tải Bản PDF Chính Thức</a>`
            : ''
        }
        <button class="btn btn-outline" onclick="window.print()">🖨️ In văn bản xác thực</button>
      </div>
    </div>
    <div class="footer">
      Văn bản này được xác thực điện tử trên cổng thông tin chính thức của Trường Đại học Nông Lâm Thái Nguyên.<br/>
      Mọi hành vi chỉnh sửa nội dung sau khi in đều không có giá trị pháp lý.
    </div>
  </div>
</body>
</html>`;
}

function formatViFormalDate(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date();
  if (Number.isNaN(d.getTime())) return 'Thái Nguyên, ngày ... tháng ... năm ...';
  const vn = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = vn.getUTCFullYear();
  return `Thái Nguyên, ngày ${dd} tháng ${mm} năm ${yyyy}`;
}

function normalizeSafeAttachments(request = {}) {
  const rawList = [];
  if (Array.isArray(request?.attachments)) rawList.push(...request.attachments);
  if (Array.isArray(request?.attachmentUrls)) rawList.push(...request.attachmentUrls);

  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const url = typeof item === 'string' ? item.trim() : String(item?.url || item?.fileUrl || '').trim();
    if (!url || seen.has(url)) continue;
    // Chỉ cho phép đường dẫn tương đối an toàn /uploads/ hoặc data:image/ (chống XSS/SSRF)
    const isSafe =
      url.startsWith('/uploads/') ||
      /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(url);
    if (!isSafe) continue;
    seen.add(url);
    const name =
      (typeof item === 'object' && item?.name) ||
      url.split('/').pop() ||
      `Minh chứng ${out.length + 1}`;
    const isImage =
      url.startsWith('data:image/') ||
      /\.(png|jpe?g|webp|gif)(\?.*)?$/i.test(url);
    out.push({ url, name: String(name), isImage });
  }
  return out;
}

/**
 * Dựng bản Đơn Điện Tử HTML chuẩn thể thức hành chính A4 (Nghị định 30/2020/NĐ-CP):
 * - Khung dùng chung (Quốc hiệu, Tiêu ngữ, Kính gửi, Thông tin SV, Địa danh ngày tháng,
 *   Chữ ký số đa cấp không viền nét đứt, Phụ lục minh chứng đính kèm, Chân trang QR)
 * - Kết hợp Template Registry (oneStopFormTemplates.js) cho nội dung đặc thù từng loại đơn.
 */
function renderSignedApplicationFormHtml({
  request,
  service,
  signatures = {},
  baseUrl = 'https://scheduler.tuaf.edu.vn',
} = {}) {
  const tpl = resolveFormTemplate({ request, service });
  const verifyUrl = request?.verifyQrCode
    ? `${baseUrl.replace(/\/+$/, '')}/verify/${encodeURIComponent(request.verifyQrCode)}`
    : `${baseUrl.replace(/\/+$/, '')}/onegate`;
  const qrImgUrl = `https://api.qrserver.com/v1/create-qr-code/?size=110x110&data=${encodeURIComponent(
    verifyUrl
  )}`;
  const fmtDateTime = (d) =>
    d
      ? new Date(d).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
      : '';

  const formData = request?.formData && typeof request.formData === 'object' ? request.formData : {};
  const studentProfile =
    formData.studentProfile && typeof formData.studentProfile === 'object'
      ? formData.studentProfile
      : {};
  const selectedExams = Array.isArray(formData.selectedExams) ? formData.selectedExams : [];
  const schemaFields = Array.isArray(service?.formSchema) ? service.formSchema : [];
  const labelByKey = new Map([
    ['reason', 'Lý do'],
    ['reasonDetail', 'Chi tiết lý do'],
    ['deferredReason', 'Ghi chú / Thông tin đợt hoãn thi'],
    ['note', 'Ghi chú bổ sung'],
    ['purpose', 'Mục đích đề nghị'],
    ['copies', 'Số bản yêu cầu'],
    ['companyName', 'Cơ quan / Doanh nghiệp liên hệ'],
  ]);
  for (const f of schemaFields) {
    labelByKey.set(f.name || f.key, f.label || f.name || f.key);
  }

  // Khi đã có bảng selectedExams chuyên biệt thì ẩn các trường môn học lặp lại
  const hasExamTable = selectedExams.length > 0;
  const hiddenKeys = new Set(tpl.hiddenFormKeys || []);
  if (!hasExamTable) {
    // Nếu SV nộp đơn cũ không có selectedExams thì vẫn giữ lại courseName/examBatchName để không mất thông tin
    hiddenKeys.delete('courseName');
    hiddenKeys.delete('courseCode');
    hiddenKeys.delete('examBatchName');
    hiddenKeys.delete('examDate');
  }

  const formRowsHtml = Object.entries(formData)
    .filter(
      ([k, val]) =>
        !hiddenKeys.has(k) &&
        val !== undefined &&
        val !== null &&
        typeof val !== 'object' &&
        String(val).trim() !== ''
    )
    .map(
      ([k, val]) => `
      <tr>
        <td class="lbl">${escapeHtml(labelByKey.get(k) || k)}:</td>
        <td class="val">${escapeHtml(val)}</td>
      </tr>`
    )
    .join('');

  let selectedExamsTableHtml = '';
  if (hasExamTable) {
    if (tpl.examTableMode === 'makeup') {
      selectedExamsTableHtml = `<table class="exam-table">
        <thead>
          <tr>
            <th style="width:36px;text-align:center;">STT</th>
            <th style="width:92px;">Mã HP</th>
            <th>Tên học phần</th>
            <th>Đợt đã hoãn</th>
            <th>Đợt thi / Lớp HP đăng ký thi ghép</th>
          </tr>
        </thead>
        <tbody>
          ${selectedExams
            .map((ex, i) => {
              const targetDetail = [
                ex.examBatchName || '',
                ex.examDate ? `Ngày thi: ${ex.examDate}` : '',
                ex.examPeriod || '',
                ex.examClassName ? `Lớp HP: ${ex.examClassName}` : '',
              ]
                .filter(Boolean)
                .join(' • ');
              const deferredInfo = [ex.deferredTerm || '', ex.deferredReason ? `(${ex.deferredReason})` : '']
                .filter(Boolean)
                .join(' ');
              return `<tr>
                <td style="text-align:center;">${i + 1}</td>
                <td>${escapeHtml(ex.courseCode || '—')}</td>
                <td><strong>${escapeHtml(ex.courseName || '')}</strong></td>
                <td>${escapeHtml(deferredInfo || 'Đã duyệt hoãn thi')}</td>
                <td>${escapeHtml(targetDetail || '—')}</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>`;
    } else {
      selectedExamsTableHtml = `<table class="exam-table">
        <thead>
          <tr>
            <th style="width:36px;text-align:center;">STT</th>
            <th style="width:92px;">Mã HP</th>
            <th>Tên học phần</th>
            <th>Đợt thi</th>
            <th>Ngày thi / Tiết / Phòng / SBD</th>
          </tr>
        </thead>
        <tbody>
          ${selectedExams
            .map((ex, i) => {
              const detail = [
                ex.examDate ? `Ngày ${ex.examDate}` : '',
                ex.examPeriod || '',
                ex.examRoom ? `Phòng ${ex.examRoom}` : '',
                ex.sbd ? `SBD ${ex.sbd}` : '',
                ex.examClassName ? `Lớp HP: ${ex.examClassName}` : '',
              ]
                .filter(Boolean)
                .join(' • ');
              return `<tr>
                <td style="text-align:center;">${i + 1}</td>
                <td>${escapeHtml(ex.courseCode || '—')}</td>
                <td><strong>${escapeHtml(ex.courseName || '')}</strong></td>
                <td>${escapeHtml(ex.examBatchName || '—')}</td>
                <td>${escapeHtml(detail || '—')}</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>`;
    }
  }

  const sigImgTag = (src, fallbackText = 'Chưa ký') => {
    if (!src) return `<div class="sig-empty">${escapeHtml(fallbackText)}</div>`;
    const safeSrc = String(src).trim();
    if (!safeSrc.startsWith('data:image/') && !safeSrc.startsWith('/uploads/onegate/signatures/')) {
      return '<div class="sig-empty">Đã xác nhận điện tử</div>';
    }
    return `<img class="sig-img" src="${escapeHtml(safeSrc)}" alt="Chữ ký điện tử" />`;
  };

  const flow = Array.isArray(request?.approvalFlow) ? request.approvalFlow : ['student'];
  const needsGvcn = flow.includes('gvcn');
  const needsFaculty = flow.includes('faculty');

  const isDeptResolved = ['completed', 'ready_for_pickup', 'APPROVED', 'READY_FOR_PICKUP'].includes(
    String(request?.status || '')
  );
  const isDeptRejected = String(request?.status || '') === 'rejected';
  const deptStatusLabel = isDeptResolved
    ? 'Đã phê duyệt / Xác nhận'
    : isDeptRejected
    ? 'Không chấp thuận'
    : 'Chờ tiếp nhận & phê duyệt';
  const deptSignerName = request?.assignedStaffName || service?.assigneeName || '';
  const deptTime = request?.completedAt || request?.updatedAt || null;

  const recipientsHtml = (tpl.recipients || [])
    .map((line) => `<div>- ${escapeHtml(line)};</div>`)
    .join('');

  const safeAttachments = normalizeSafeAttachments(request);
  const attachmentsSectionHtml =
    safeAttachments.length > 0
      ? `<div class="appendix">
          <div class="section">PHỤ LỤC: MINH CHỨNG ĐÍNH KÈM (${safeAttachments.length} tệp)</div>
          <div class="att-list">
            ${safeAttachments
              .map((att, idx) =>
                att.isImage
                  ? `<div class="att-item">
                      <div class="att-caption">Minh chứng ${idx + 1}: ${escapeHtml(att.name)}</div>
                      <img class="att-img" src="${escapeHtml(att.url)}" alt="${escapeHtml(att.name)}" />
                    </div>`
                  : `<div class="att-item">
                      <div class="att-caption">Tài liệu ${idx + 1}: <a href="${escapeHtml(att.url)}" target="_blank">${escapeHtml(att.name)}</a></div>
                    </div>`
              )
              .join('')}
          </div>
        </div>`
      : '';

  const formalDateStr = formatViFormalDate(request?.submittedAt || request?.studentSignedAt || request?.createdAt);

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(tpl.title)} #${escapeHtml(request?.requestCode || '')} — TUAF</title>
  <style>
    @page { size: A4; margin: 16mm 18mm; }
    * { box-sizing: border-box; }
    body {
      font-family: 'Times New Roman', Times, serif;
      background: #ffffff;
      color: #111827;
      margin: 0 auto;
      max-width: 800px;
      padding: 26px 34px;
      font-size: 13.5pt;
      line-height: 1.5;
    }
    .nation { text-align: center; font-weight: bold; font-size: 13pt; text-transform: uppercase; letter-spacing: 0.3px; }
    .motto { text-align: center; font-weight: bold; font-size: 13.5pt; margin-bottom: 4px; }
    .motto-line { width: 170px; height: 1px; background: #111827; margin: 0 auto 18px; }
    .doc-title { text-align: center; font-weight: bold; font-size: 16pt; text-transform: uppercase; margin: 8px 0 4px; color: #111827; }
    .doc-code { text-align: center; font-size: 10.5pt; color: #475569; margin-bottom: 16px; font-family: Arial, sans-serif; }
    .recipients { display: flex; gap: 12px; margin: 0 0 14px 24px; font-size: 13pt; }
    .recipients-lbl { font-weight: bold; font-style: italic; white-space: nowrap; }
    .recipients-list { flex: 1; font-weight: bold; }
    .section { font-weight: bold; font-size: 13pt; margin: 12px 0 6px; text-transform: uppercase; color: #111827; }
    table.info { width: 100%; border-collapse: collapse; font-size: 13pt; }
    table.info td { padding: 3px 4px; vertical-align: top; }
    table.info td.lbl { width: 195px; color: #1f2937; font-weight: bold; }
    table.info td.val { color: #111827; }
    .intro-para { text-indent: 24px; text-align: justify; margin: 8px 0 10px; font-size: 13pt; }
    .closing-para { text-indent: 24px; text-align: justify; margin: 12px 0 6px; font-size: 13pt; }
    .date-line { text-align: right; font-style: italic; font-size: 13pt; margin: 14px 8px 6px 0; }
    table.exam-table { width: 100%; border-collapse: collapse; margin: 8px 0 10px; font-size: 12pt; }
    table.exam-table th, table.exam-table td { border: 1px solid #334155; padding: 6px 8px; text-align: left; vertical-align: top; }
    table.exam-table th { background: #f1f5f9; color: #0f172a; font-weight: bold; }
    .sig-grid { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-top: 10px; text-align: center; }
    .sig-col { flex: 1; padding: 6px 4px; min-height: 140px; }
    .sig-role { font-weight: bold; font-size: 11.5pt; text-transform: uppercase; line-height: 1.3; }
    .sig-sub { font-size: 10.5pt; font-style: italic; color: #475569; margin-bottom: 4px; }
    .sig-img { max-width: 140px; max-height: 62px; object-fit: contain; display: block; margin: 4px auto; }
    .sig-empty { height: 58px; display: flex; align-items: center; justify-content: center; color: #64748b; font-style: italic; font-size: 10.5pt; }
    .sig-status-ok { height: 58px; display: flex; align-items: center; justify-content: center; color: #15803d; font-weight: bold; font-size: 11pt; }
    .sig-status-rej { height: 58px; display: flex; align-items: center; justify-content: center; color: #b91c1c; font-weight: bold; font-size: 11pt; }
    .sig-name { font-weight: bold; font-size: 12pt; margin-top: 4px; }
    .sig-time { font-size: 9.5pt; color: #475569; font-family: Arial, sans-serif; margin-top: 2px; }
    .sig-note { font-size: 10.5pt; color: #1e293b; font-style: italic; margin-top: 3px; }
    .verify-foot { margin-top: 20px; padding-top: 10px; border-top: 1px solid #cbd5e1; display: flex; align-items: center; justify-content: space-between; gap: 14px; font-family: Arial, sans-serif; font-size: 9.5pt; color: #475569; }
    .appendix { margin-top: 24px; padding-top: 14px; border-top: 1.5px solid #cbd5e1; page-break-before: always; }
    .att-list { display: flex; flex-direction: column; gap: 16px; margin-top: 10px; }
    .att-item { border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px; text-align: center; page-break-inside: avoid; }
    .att-caption { font-family: Arial, sans-serif; font-size: 10.5pt; font-weight: bold; color: #334155; margin-bottom: 8px; text-align: left; }
    .att-img { max-width: 100%; max-height: 520px; object-fit: contain; display: block; margin: 0 auto; border-radius: 4px; }
    @media print {
      body { padding: 0; max-width: none; }
    }
  </style>
</head>
<body>
  <div class="nation">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
  <div class="motto">Độc lập - Tự do - Hạnh phúc</div>
  <div class="motto-line"></div>

  <div class="doc-title">${escapeHtml(tpl.title)}</div>
  <div class="doc-code">Mã hồ sơ: ${escapeHtml(request?.requestCode || '')} • Đơn vị thụ lý: ${escapeHtml(tpl.deptName)}</div>

  <div class="recipients">
    <div class="recipients-lbl">Kính gửi:</div>
    <div class="recipients-list">${recipientsHtml}</div>
  </div>

  <div class="section">I. Thông tin người làm đơn</div>
  <table class="info">
    <tr><td class="lbl">Họ và tên sinh viên:</td><td class="val"><strong>${escapeHtml(request?.studentFullName || '')}</strong></td></tr>
    <tr><td class="lbl">Mã sinh viên:</td><td class="val">${escapeHtml(request?.studentUsername || 'Cựu sinh viên')}${studentProfile.dob ? ` &nbsp;•&nbsp; Ngày sinh: ${escapeHtml(studentProfile.dob)}` : ''}${studentProfile.idCard || request?.nationalId ? ` &nbsp;•&nbsp; CCCD: ${escapeHtml(studentProfile.idCard || request?.nationalId)}` : ''}</td></tr>
    <tr><td class="lbl">Lớp / Khóa / Hệ ĐT:</td><td class="val">${escapeHtml(request?.studentClass || studentProfile.className || '—')}${studentProfile.cohort ? ` &nbsp;•&nbsp; Khóa ${escapeHtml(studentProfile.cohort)}` : ''}${studentProfile.educationSystem ? ` &nbsp;•&nbsp; ${escapeHtml(studentProfile.educationSystem)}` : ''}</td></tr>
    <tr><td class="lbl">Ngành / Khoa:</td><td class="val">${escapeHtml(studentProfile.majorName || '—')}${request?.studentFaculty || studentProfile.facultyName ? ` &nbsp;•&nbsp; ${escapeHtml(request?.studentFaculty || studentProfile.facultyName)}` : ''}</td></tr>
    <tr><td class="lbl">Số điện thoại / Email:</td><td class="val">${escapeHtml(request?.studentPhone || '—')} &nbsp;•&nbsp; ${escapeHtml(request?.studentEmail || studentProfile.schoolEmail || '—')}</td></tr>
  </table>

  <div class="section">II. Nội dung đề nghị</div>
  <p class="intro-para">${escapeHtml(tpl.introParagraph)}</p>
  ${selectedExamsTableHtml}
  ${formRowsHtml ? `<table class="info">${formRowsHtml}</table>` : ''}
  <p class="closing-para">${escapeHtml(tpl.closingCommitment)}</p>

  <div class="date-line">${escapeHtml(formalDateStr)}</div>

  <div class="sig-grid">
    ${
      tpl.showDepartmentApproval
        ? `<div class="sig-col">
            <div class="sig-role">${escapeHtml(tpl.departmentApprovalLabel || tpl.deptName)}</div>
            <div class="sig-sub">(Xác nhận giải quyết)</div>
            ${
              isDeptResolved
                ? `<div class="sig-status-ok">✓ ${escapeHtml(deptStatusLabel)}</div>`
                : isDeptRejected
                ? `<div class="sig-status-rej">✕ ${escapeHtml(deptStatusLabel)}</div>`
                : `<div class="sig-empty">${escapeHtml(deptStatusLabel)}</div>`
            }
            ${isDeptResolved && deptSignerName ? `<div class="sig-name">${escapeHtml(deptSignerName)}</div>` : ''}
            ${isDeptResolved && deptTime ? `<div class="sig-time">${escapeHtml(fmtDateTime(deptTime))}</div>` : ''}
            ${request?.staffNote ? `<div class="sig-note">"${escapeHtml(request.staffNote)}"</div>` : ''}
          </div>`
        : ''
    }
    ${
      needsFaculty
        ? `<div class="sig-col">
            <div class="sig-role">Ban Chủ nhiệm Khoa</div>
            <div class="sig-sub">(Ký, ghi rõ họ tên)</div>
            ${sigImgTag(signatures.faculty || request?.facultySignatureUrl, 'Chờ ký duyệt')}
            <div class="sig-name">${escapeHtml(request?.facultySignedBy || '')}</div>
            ${request?.facultySignedAt ? `<div class="sig-time">${escapeHtml(fmtDateTime(request.facultySignedAt))}</div>` : ''}
            ${request?.facultyNote ? `<div class="sig-note">"${escapeHtml(request.facultyNote)}"</div>` : ''}
          </div>`
        : ''
    }
    ${
      needsGvcn
        ? `<div class="sig-col">
            <div class="sig-role">Giáo viên Chủ nhiệm</div>
            <div class="sig-sub">(Ký, ghi rõ họ tên)</div>
            ${sigImgTag(signatures.gvcn || request?.gvcnSignatureUrl, 'Chờ ký duyệt')}
            <div class="sig-name">${escapeHtml(request?.gvcnSignedBy || request?.homeroomNotedBy || '')}</div>
            ${request?.gvcnSignedAt ? `<div class="sig-time">${escapeHtml(fmtDateTime(request.gvcnSignedAt))}</div>` : ''}
            ${request?.homeroomNote ? `<div class="sig-note">"${escapeHtml(request.homeroomNote)}"</div>` : ''}
          </div>`
        : ''
    }
    <div class="sig-col">
      <div class="sig-role">Người làm đơn</div>
      <div class="sig-sub">(Ký, ghi rõ họ tên)</div>
      ${sigImgTag(signatures.student || request?.studentSignatureUrl, 'Chưa ký')}
      <div class="sig-name">${escapeHtml(request?.studentFullName || '')}</div>
      ${request?.studentSignedAt ? `<div class="sig-time">${escapeHtml(fmtDateTime(request.studentSignedAt))}</div>` : ''}
    </div>
  </div>

  <div class="verify-foot">
    <div>
      <strong>Xác thực điện tử nội bộ TUAF:</strong> Chữ ký được gắn trực tiếp theo tài khoản định danh đã đăng nhập.<br/>
      Mã xác thực: <code>${escapeHtml(request?.verifyQrCode || request?.requestCode || '')}</code> • Kiểm tra tại: ${escapeHtml(verifyUrl)}
    </div>
    <img src="${escapeHtml(qrImgUrl)}" width="72" height="72" alt="QR" />
  </div>

  ${attachmentsSectionHtml}
</body>
</html>`;
}

/**
 * Tạo tệp Đơn điện tử có nhúng chữ ký (.html hiển thị trực tiếp trên WebView/trình duyệt & in PDF chuẩn tiếng Việt).
 */
function saveSignedApplicationForm({
  request,
  service,
  signatures = {},
  baseUrl = 'https://scheduler.tuaf.edu.vn',
} = {}) {
  const html = renderSignedApplicationFormHtml({ request, service, signatures, baseUrl });
  const formsDir = path.resolve(UPLOAD_ROOT, 'forms');
  if (!fs.existsSync(formsDir)) {
    fs.mkdirSync(formsDir, { recursive: true });
  }
  const safeCode = String(request?.requestCode || 'form').replace(/[^A-Za-z0-9_-]/g, '');
  const fileName = `form_${safeCode}_${Date.now()}.html`;
  const targetPath = path.resolve(formsDir, path.basename(fileName));
  if (!targetPath.startsWith(formsDir + path.sep)) {
    throw new Error('Đường dẫn lưu đơn điện tử không hợp lệ!');
  }
  fs.writeFileSync(targetPath, html, { encoding: 'utf8', mode: 0o644 });
  return {
    fileUrl: `/uploads/onegate/forms/${fileName}`,
    html,
  };
}

module.exports = {
  generateSimpleCertificatePdf,
  renderVerificationPageHtml,
  renderSignedApplicationFormHtml,
  saveSignedApplicationForm,
};
