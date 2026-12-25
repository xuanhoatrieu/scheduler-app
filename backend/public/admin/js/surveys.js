/**
 * Tab "Khảo sát & ĐBCL" (TUAF Survey & Quality Assurance) trong Admin Portal.
 * - Sử dụng DOM API an toàn (createElement + textContent) chống XSS tuyệt đối.
 * - 3 phân khu chính:
 *   1. Bộ câu hỏi (Đồng bộ 9 mẫu QLDG từ CSDL TUAF + Import file CSV/JSON)
 *   2. Quản lý Đợt khảo sát (Đúng đối tượng, đúng Hệ đào tạo ĐH/SĐH & cấu hình Chế tài)
 *   3. Báo cáo Thống kê Ẩn danh (Ngưỡng >= 5 phiếu, lọc phiếu tích bừa & Xuất Excel .xlsx)
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const toast = (type, text) => {
    if (typeof window.showToast === 'function') window.showToast(type, text);
    else alert(text);
  };

  const el = (tag, opts = {}, children = []) => {
    const node = document.createElement(tag);
    if (opts.className) node.className = opts.className;
    if (opts.text != null) node.textContent = String(opts.text);
    if (opts.style) node.setAttribute('style', opts.style);
    if (opts.type) node.setAttribute('type', opts.type);
    if (opts.value != null) node.value = opts.value;
    if (opts.onclick) node.addEventListener('click', opts.onclick);
    for (const c of children) if (c) node.appendChild(c);
    return node;
  };

  const clear = (node) => {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  };

  const AUDIENCE_LABELS = {
    student: 'SV Đại học',
    postgraduate: 'HV Sau đại học (SĐH)',
    lecturer: 'Giảng viên',
    staff: 'Cán bộ QL / CV / NV',
    external: 'Ngoài trường',
    all: 'Tất cả'
  };

  const EDU_LABELS = {
    undergraduate: 'Hệ Đại học',
    postgraduate: 'Hệ Sau đại học (ThS/TS)',
    all: 'Mọi hệ'
  };

  const ENF_LABELS = {
    none: 'Không chế tài',
    soft_nudge: 'Nhắc mềm (Push/Banner)',
    lock_course_grade: '🔒 Khóa điểm học phần',
    lock_onestop: '🔒 Chặn gửi Một cửa',
    lock_teaching_payment: '🔒 Khóa mềm Thanh toán giờ giảng'
  };

  let cachedTemplates = [];
  let cachedCampaigns = [];
  let cachedMeta = { educationSystems: [], supportUnits: [] };
  let activeAnalyticsCampaignId = null;

  async function apiJson(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      throw new Error(data.message || `HTTP ${res.status}`);
    }
    return data;
  }

  async function loadSurveyAdminAll() {
    try {
      const [tplRes, campRes, metaRes] = await Promise.all([
        apiJson('/api/admin/surveys/templates'),
        apiJson('/api/admin/surveys/campaigns'),
        apiJson('/api/admin/surveys/meta').catch(() => ({ data: { educationSystems: [], supportUnits: [] } }))
      ]);
      cachedTemplates = tplRes.data || [];
      cachedCampaigns = campRes.data || [];
      cachedMeta = metaRes.data || { educationSystems: [], supportUnits: [] };
      renderTemplatesTable();
      renderCampaignTemplateOptions();
      renderHeCheckboxes();
      renderCampaignsTable();
    } catch (err) {
      toast('error', 'Không thể tải dữ liệu khảo sát: ' + err.message);
    }
  }

  function renderTemplatesTable() {
    const tbody = $('srv-templates-tbody');
    if (!tbody) return;
    clear(tbody);
    if (cachedTemplates.length === 0) {
      const tr = el('tr', {}, [
        el('td', {
          text: 'Chưa có bộ câu hỏi nào. Hãy bấm "Đồng bộ 9 mẫu QLDG từ CSDL Trường" hoặc Import CSV/JSON.',
          style: 'text-align:center;color:#64748b;padding:20px;'
        })
      ]);
      tr.firstChild.colSpan = 6;
      tbody.appendChild(tr);
      return;
    }

    cachedTemplates.forEach((t) => {
      const editBtn = el('button', {
        className: 'btn btn-secondary',
        style: 'padding:4px 8px;font-size:11px;',
        text: '✏️ Sửa câu hỏi',
        onclick: () => openTemplateQuestionsEditor(t)
      });

      const tr = el('tr', {}, [
        el('td', { text: t.code, style: 'font-weight:700;font-family:monospace;' }),
        el('td', { text: t.title }),
        el('td', { text: t.sourceType === 'tuaf_qldg' ? 'CSDL Trường (QLDG)' : 'Import File' }),
        el('td', { text: AUDIENCE_LABELS[t.audienceType] || t.audienceType }),
        el('td', { text: EDU_LABELS[t.educationLevelScope] || t.educationLevelScope }),
        el('td', { text: `${t.questionCount || 0} câu`, style: 'font-weight:700;text-align:center;' }),
        el('td', {}, [editBtn])
      ]);
      tbody.appendChild(tr);
    });
  }

  let editingTemplate = null;

  async function openTemplateQuestionsEditor(template) {
    editingTemplate = template;
    const panel = $('srv-editor-panel');
    if (!panel) return;
    panel.style.display = 'block';
    $('srv-editor-title').textContent = `✏️ Chỉnh sửa trực tiếp bộ câu hỏi: [${template.code}] ${template.title}`;
    await reloadEditorQuestions();
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function reloadEditorQuestions() {
    if (!editingTemplate) return;
    const tbody = $('srv-editor-tbody');
    if (!tbody) return;
    clear(tbody);
    try {
      const res = await apiJson(`/api/admin/surveys/templates/${editingTemplate.id}/questions`);
      const list = res.data || [];
      list.forEach((q) => {
        const inpSection = el('input', { type: 'text', value: q.sectionTitle || '', className: 'form-control', style: 'font-size:12px;min-width:140px;' });
        const inpCode = el('input', { type: 'text', value: q.questionCode || '', className: 'form-control', style: 'font-size:12px;width:65px;' });
        const inpText = el('input', { type: 'text', value: q.questionText || '', className: 'form-control', style: 'font-size:12px;min-width:260px;' });
        const selType = el('select', { className: 'form-control', style: 'font-size:12px;' }, [
          el('option', { value: 'likert_5', text: 'Likert 5 mức' }),
          el('option', { value: 'single_choice', text: 'Chọn 1' }),
          el('option', { value: 'multi_choice', text: 'Chọn nhiều' }),
          el('option', { value: 'text', text: 'Tự luận mở' })
        ]);
        selType.value = q.questionType || 'likert_5';
        const chkReq = el('input', { type: 'checkbox' });
        chkReq.checked = Boolean(q.isRequired);

        const btnSave = el('button', {
          className: 'btn btn-primary',
          style: 'padding:4px 8px;font-size:11px;margin-right:4px;',
          text: '💾 Lưu',
          onclick: async () => {
            try {
              await apiJson(`/api/admin/surveys/questions/${q.id}`, {
                method: 'PUT',
                body: JSON.stringify({
                  sectionTitle: inpSection.value.trim(),
                  questionCode: inpCode.value.trim(),
                  questionText: inpText.value.trim(),
                  questionType: selType.value,
                  isRequired: chkReq.checked,
                  isScored: selType.value !== 'text'
                })
              });
              toast('success', 'Đã lưu câu hỏi — App Mobile tự cập nhật ngay!');
            } catch (e) {
              toast('error', e.message);
            }
          }
        });

        const btnDel = el('button', {
          className: 'btn btn-secondary',
          style: 'padding:4px 8px;font-size:11px;color:#b91c1c;',
          text: '🗑',
          onclick: async () => {
            if (!confirm(`Xóa câu "${q.questionCode}: ${q.questionText}"?`)) return;
            try {
              await apiJson(`/api/admin/surveys/questions/${q.id}`, { method: 'DELETE' });
              toast('success', 'Đã xóa câu hỏi.');
              await reloadEditorQuestions();
              await loadSurveyAdminAll();
            } catch (e) {
              toast('error', e.message);
            }
          }
        });

        tbody.appendChild(
          el('tr', {}, [
            el('td', {}, [inpCode]),
            el('td', {}, [inpSection]),
            el('td', {}, [inpText]),
            el('td', {}, [selType]),
            el('td', { style: 'text-align:center;' }, [chkReq]),
            el('td', {}, [btnSave, btnDel])
          ])
        );
      });
    } catch (e) {
      toast('error', 'Không tải được câu hỏi: ' + e.message);
    }
  }

  function renderCampaignTemplateOptions() {
    const sel = $('srv-camp-template');
    if (!sel) return;
    clear(sel);
    cachedTemplates.forEach((t) => {
      const opt = el('option', {
        value: t.id,
        text: `[${t.code}] ${t.title} (${t.questionCount || 0} câu)`
      });
      sel.appendChild(opt);
    });
  }

  function renderHeCheckboxes() {
    const wrap = $('srv-camp-he-wrap');
    if (!wrap) return;
    clear(wrap);
    (cachedMeta.educationSystems || []).forEach((h) => {
      const cb = el('input', { type: 'checkbox', value: String(h.heId), className: 'srv-he-checkbox' });
      const lbl = el(
        'label',
        {
          style:
            'display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;cursor:pointer;'
        },
        [cb, el('span', { text: `${h.heName} (${h.educationLevel === 'postgraduate' ? 'SĐH' : 'ĐH'})` })]
      );
      wrap.appendChild(lbl);
    });
  }

  function renderCampaignsTable() {
    const tbody = $('srv-campaigns-tbody');
    if (!tbody) return;
    clear(tbody);

    if (cachedCampaigns.length === 0) {
      const tr = el('tr', {}, [
        el('td', { text: 'Chưa có đợt khảo sát nào được tạo.', style: 'text-align:center;color:#64748b;padding:20px;' })
      ]);
      tr.firstChild.colSpan = 7;
      tbody.appendChild(tr);
      return;
    }

    cachedCampaigns.forEach((c) => {
      const periodStr = `${c.startAt ? new Date(c.startAt).toLocaleDateString('vi-VN') : ''} → ${
        c.endAt ? new Date(c.endAt).toLocaleDateString('vi-VN') : ''
      }`;
      const statusBtn = el('button', {
        className: 'btn btn-secondary',
        style: 'padding:4px 8px;font-size:11px;margin-right:4px;',
        text: c.status === 'active' ? 'Đóng đợt' : 'Mở đợt',
        onclick: async () => {
          const next = c.status === 'active' ? 'closed' : 'active';
          try {
            await apiJson(`/api/admin/surveys/campaigns/${c.id}`, {
              method: 'PUT',
              body: JSON.stringify({ status: next })
            });
            toast('success', `Đã chuyển đợt "${c.title}" sang trạng thái ${next}.`);
            loadSurveyAdminAll();
          } catch (e) {
            toast('error', e.message);
          }
        }
      });

      const statsBtn = el('button', {
        className: 'btn btn-primary',
        style: 'padding:4px 8px;font-size:11px;margin-right:4px;',
        text: '📊 Thống kê',
        onclick: () => loadCampaignAnalyticsView(c.id)
      });

      const exportBtn = el('button', {
        className: 'btn btn-secondary',
        style: 'padding:4px 8px;font-size:11px;',
        text: '📥 Excel',
        onclick: () => {
          const exclude = $('srv-exclude-flagged')?.checked ? 'true' : 'false';
          window.open(`/api/admin/surveys/campaigns/${c.id}/export?excludeFlagged=${exclude}`, '_blank');
        }
      });

      const tr = el('tr', {}, [
        el('td', { text: c.title, style: 'font-weight:700;' }),
        el('td', { text: `${AUDIENCE_LABELS[c.audienceType] || c.audienceType} / ${EDU_LABELS[c.educationLevelScope] || c.educationLevelScope}` }),
        el('td', { text: ENF_LABELS[c.enforcementMode] || c.enforcementMode }),
        el('td', { text: c.schoolYear ? `HK${c.semester || ''} ${c.schoolYear}` : '—' }),
        el('td', { text: periodStr, style: 'font-size:12px;' }),
        el('td', {
          text: c.status === 'active' ? '🟢 Đang mở' : c.status === 'closed' ? '🔴 Đã đóng' : '⚪ Nháp',
          style: 'font-weight:700;'
        }),
        el('td', {}, [statusBtn, statsBtn, exportBtn])
      ]);
      tbody.appendChild(tr);
    });
  }

  async function loadCampaignAnalyticsView(campaignId) {
    activeAnalyticsCampaignId = campaignId;
    const panel = $('srv-analytics-panel');
    if (!panel) return;
    panel.style.display = 'block';
    const exclude = $('srv-exclude-flagged')?.checked ? 'true' : 'false';
    try {
      const res = await apiJson(`/api/admin/surveys/campaigns/${campaignId}/analytics?excludeFlagged=${exclude}`);
      const d = res.data;
      $('srv-analytics-title').textContent = `📊 Báo cáo Ẩn danh: ${d.campaign.title}`;
      $('srv-stat-raw').textContent = String(d.summary.totalResponsesRaw);
      $('srv-stat-flagged').textContent = String(d.summary.flaggedResponses);
      $('srv-stat-analyzed').textContent = String(d.summary.analyzedResponses);
      $('srv-stat-avg').textContent = d.summary.overallAvgScore != null ? `${d.summary.overallAvgScore} / 5` : '—';

      const tBody = $('srv-analytics-targets-tbody');
      clear(tBody);
      (d.targetStats || []).forEach((t) => {
        const fbText = t.anonymityProtected
          ? `(Ẩn góp ý mở do số phiếu < ${d.campaign.minAnonymityThreshold})`
          : (t.openFeedbacks || []).slice(0, 3).join(' | ') || '—';
        tBody.appendChild(
          el('tr', {}, [
            el('td', { text: t.targetName, style: 'font-weight:600;' }),
            el('td', { text: String(t.responseCount), style: 'text-align:center;font-weight:700;' }),
            el('td', { text: t.avgScore != null ? String(t.avgScore) : '—', style: 'text-align:center;font-weight:700;' }),
            el('td', { text: fbText, style: 'font-size:12px;' })
          ])
        );
      });
    } catch (e) {
      toast('error', 'Lỗi tải thống kê: ' + e.message);
    }
  }

  function bindSurveyEvents() {
    const btnSync = $('btn-srv-sync-qldg');
    if (btnSync) {
      btnSync.addEventListener('click', async () => {
        btnSync.disabled = true;
        try {
          const res = await apiJson('/api/admin/surveys/templates/sync-qldg', { method: 'POST' });
          toast('success', res.message || 'Đồng bộ QLDG thành công!');
          await loadSurveyAdminAll();
        } catch (e) {
          toast('error', e.message);
        } finally {
          btnSync.disabled = false;
        }
      });
    }

    const btnImport = $('btn-srv-import-tpl');
    if (btnImport) {
      btnImport.addEventListener('click', async () => {
        const title = $('srv-imp-title')?.value?.trim();
        const code = $('srv-imp-code')?.value?.trim();
        const audienceType = $('srv-imp-audience')?.value || 'student';
        const educationLevelScope = $('srv-imp-edu')?.value || 'undergraduate';
        const scopeType = $('srv-imp-scope')?.value || 'course_evaluation';
        const rawText = $('srv-imp-content')?.value?.trim();
        if (!title || !rawText) {
          toast('error', 'Vui lòng nhập Tên bộ câu hỏi và nội dung CSV hoặc JSON!');
          return;
        }
        try {
          let payload = { code, title, audienceType, educationLevelScope, scopeType };
          if (rawText.startsWith('{') || rawText.startsWith('[')) {
            const parsedJson = JSON.parse(rawText);
            payload.questions = Array.isArray(parsedJson) ? parsedJson : parsedJson.questions || [];
          } else {
            payload.csvText = rawText;
          }
          const res = await apiJson('/api/admin/surveys/templates/import', {
            method: 'POST',
            body: JSON.stringify(payload)
          });
          toast('success', res.message);
          $('srv-imp-content').value = '';
          await loadSurveyAdminAll();
        } catch (e) {
          toast('error', 'Lỗi Import: ' + e.message);
        }
      });
    }

    const fileInput = $('srv-imp-file');
    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          if ($('srv-imp-content')) $('srv-imp-content').value = String(reader.result || '');
        };
        reader.readAsText(file, 'UTF-8');
      });
    }

    const btnCreateCamp = $('btn-srv-create-campaign');
    if (btnCreateCamp) {
      btnCreateCamp.addEventListener('click', async () => {
        const title = $('srv-camp-title')?.value?.trim();
        const templateId = $('srv-camp-template')?.value;
        const audienceType = $('srv-camp-audience')?.value || 'student';
        const educationLevelScope = $('srv-camp-edu')?.value || 'undergraduate';
        const scopeType = $('srv-camp-scope')?.value || 'course_evaluation';
        const enforcementMode = $('srv-camp-enforcement')?.value || 'lock_course_grade';
        const semester = $('srv-camp-semester')?.value;
        const schoolYear = $('srv-camp-year')?.value?.trim();
        const startAt = $('srv-camp-start')?.value;
        const endAt = $('srv-camp-end')?.value;
        const allowedHeIds = Array.from(document.querySelectorAll('.srv-he-checkbox:checked')).map((c) => Number(c.value));

        if (!title || !templateId || !startAt || !endAt) {
          toast('error', 'Vui lòng nhập đầy đủ Tên đợt, Bộ câu hỏi, Ngày bắt đầu và Ngày kết thúc!');
          return;
        }
        try {
          const res = await apiJson('/api/admin/surveys/campaigns', {
            method: 'POST',
            body: JSON.stringify({
              title,
              templateId,
              audienceType,
              educationLevelScope,
              allowedHeIds,
              scopeType,
              enforcementMode,
              semester: semester ? Number(semester) : null,
              schoolYear: schoolYear || null,
              startAt,
              endAt,
              status: 'active'
            })
          });
          toast('success', res.message);
          $('srv-camp-title').value = '';
          await loadSurveyAdminAll();
        } catch (e) {
          toast('error', e.message);
        }
      });
    }

    const chkFlagged = $('srv-exclude-flagged');
    if (chkFlagged) {
      chkFlagged.addEventListener('change', () => {
        if (activeAnalyticsCampaignId) loadCampaignAnalyticsView(activeAnalyticsCampaignId);
      });
    }

    const btnRemind = $('btn-srv-send-reminders');
    if (btnRemind) {
      btnRemind.addEventListener('click', async () => {
        try {
          const res = await apiJson('/api/admin/surveys/reminders/send', { method: 'POST' });
          toast('success', res.message);
        } catch (e) {
          toast('error', e.message);
        }
      });
    }

    const btnAddQ = $('btn-srv-add-question');
    if (btnAddQ) {
      btnAddQ.addEventListener('click', async () => {
        if (!editingTemplate) return;
        const sectionTitle = $('srv-newq-section')?.value?.trim() || 'Nội dung đánh giá';
        const questionCode = $('srv-newq-code')?.value?.trim() || '';
        const questionText = $('srv-newq-text')?.value?.trim() || '';
        const questionType = $('srv-newq-type')?.value || 'likert_5';
        if (!questionText) {
          toast('error', 'Vui lòng nhập nội dung câu hỏi mới!');
          return;
        }
        try {
          await apiJson(`/api/admin/surveys/templates/${editingTemplate.id}/questions`, {
            method: 'POST',
            body: JSON.stringify({
              sectionTitle,
              questionCode,
              questionText,
              questionType,
              isRequired: questionType !== 'text',
              isScored: questionType !== 'text'
            })
          });
          $('srv-newq-code').value = '';
          $('srv-newq-text').value = '';
          toast('success', 'Đã thêm câu hỏi mới — App Mobile tự hiển thị ngay!');
          await reloadEditorQuestions();
          await loadSurveyAdminAll();
        } catch (e) {
          toast('error', e.message);
        }
      });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindSurveyEvents();
    const navBtn = $('nav-surveys');
    if (navBtn) {
      navBtn.addEventListener('click', () => loadSurveyAdminAll());
    }
  });

  window.loadSurveyAdminAll = loadSurveyAdminAll;
})();
