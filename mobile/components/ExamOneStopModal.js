import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { createOneStopRequest } from '../services/api';
import { Colors } from '../theme/colors';

const DEFER_REASONS = [
  'Ốm đau / Nằm viện có giấy xác nhận y tế',
  'Trùng lịch thi với học phần khác',
  'Sự việc gia đình đột xuất',
  'Lý do chính đáng khác',
];

const formatViIso = (val) => {
  if (!val || typeof val !== 'string') return '';
  const m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : val;
};

const parseFlexibleIso = (val) => {
  if (!val || typeof val !== 'string') return '';
  const str = val.trim();
  const ymd = str.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (ymd) return `${ymd[1]}-${String(ymd[2]).padStart(2, '0')}-${String(ymd[3]).padStart(2, '0')}`;
  const dmy = str.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmy) return `${dmy[3]}-${String(dmy[2]).padStart(2, '0')}-${String(dmy[1]).padStart(2, '0')}`;
  return '';
};

const getVnTodayIso = () => {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return vn.toISOString().split('T')[0];
};

const ATTACHMENT_PICKER_HTML = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
<style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
  body { margin: 0; padding: 6px 0; background: transparent; }
  .btn { display: inline-flex; align-items: center; justify-content: center; width: 100%; padding: 10px 12px; border-radius: 10px; border: 1.5px dashed #166534; background: #f0fdf4; color: #166534; font-weight: 700; font-size: 13px; cursor: pointer; }
  input { display: none; }
</style>
</head>
<body>
  <label class="btn" for="attInput">📎 Chọn / Chụp ảnh minh chứng (giấy y tế...)</label>
  <input id="attInput" type="file" accept="image/png,image/jpeg" onchange="onPick(event)" />
<script>
  function onPick(ev) {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
      const img = new Image();
      img.onload = function() {
        const maxW = 1100;
        const scale = Math.min(1, maxW / img.width);
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const dataUri = c.toDataURL('image/jpeg', 0.82);
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'attachment',
          name: file.name || 'minh_chung.jpg',
          base64: dataUri
        }));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
    ev.target.value = '';
  }
</script>
</body>
</html>`;

/**
 * Modal Dịch vụ Phòng Đào tạo gồm 2 Tab:
 * - Tab 1: Xin hoãn thi (DON_HOAN_THI) — chọn nhiều môn từ lịch thi hiện có + minh chứng
 * - Tab 2: Đăng ký thi ghép (DANG_KY_THI_GHEP) — chọn nhiều môn đã hoãn + chọn đợt thi/ca thi sắp mở
 * Quy trình duyệt 3 cấp: SV ký → GVCN → BCN Khoa → Phòng Đào tạo (Push + Email ở mọi cấp).
 */
export default function ExamOneStopModal({
  visible,
  initialTab = 'defer', // 'defer' | 'makeup'
  deferService = null,
  makeupService = null,
  user,
  studentProfile = {},
  examContext = { deferrableExams: [], deferredCourses: [], upcomingBatches: [] },
  mySignature = null,
  prefillMakeupOpp = null,
  onOpenSignature,
  onClose,
  onSubmitted,
  onSurveyRequired,
}) {
  const [tab, setTab] = useState(initialTab);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [extraNote, setExtraNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Tab 1: Xin hoãn thi (multi-select)
  const [selectedDeferKeys, setSelectedDeferKeys] = useState({});
  const [manualDeferExams, setManualDeferExams] = useState([]);
  const [showManualDefer, setShowManualDefer] = useState(false);
  const [manualDeferName, setManualDeferName] = useState('');
  const [manualDeferCode, setManualDeferCode] = useState('');
  const [manualDeferDate, setManualDeferDate] = useState('');
  const [deferReason, setDeferReason] = useState(DEFER_REASONS[0]);
  const [deferReasonDetail, setDeferReasonDetail] = useState('');
  const [attachments, setAttachments] = useState([]); // [{ name, base64 }]

  // Tab 2: Đăng ký thi ghép (multi-select)
  const [selectedMakeupMap, setSelectedMakeupMap] = useState({}); // { [courseKey]: { ...examItem } }
  const [showManualMakeup, setShowManualMakeup] = useState(false);
  const [manualMakeupName, setManualMakeupName] = useState('');
  const [manualMakeupCode, setManualMakeupCode] = useState('');
  const [manualMakeupBatchId, setManualMakeupBatchId] = useState(null);
  const [makeupNote, setMakeupNote] = useState('');

  const deferrableExams = examContext?.deferrableExams || [];
  const deferredCourses = examContext?.deferredCourses || [];
  const upcomingBatches = examContext?.upcomingBatches || [];

  useEffect(() => {
    if (!visible) return;
    setTab(initialTab || 'defer');
    setPhone(studentProfile?.phone || user?.phone || '');
    setEmail(studentProfile?.schoolEmail || studentProfile?.email || user?.email || '');
    setExtraNote('');
    setAttachments([]);
    setShowManualDefer(false);
    setShowManualMakeup(false);

    // Pre-select nếu đi từ banner / Push Notification nhắc thi ghép (chỉ pre-select đợt còn hạn nộp)
    if (initialTab === 'makeup' && prefillMakeupOpp && prefillMakeupOpp.isRegistrationOpen !== false) {
      const key = prefillMakeupOpp.courseCode || prefillMakeupOpp.courseName;
      setSelectedMakeupMap({
        [key]: {
          idMon: prefillMakeupOpp.idMon || null,
          courseCode: prefillMakeupOpp.courseCode || '',
          courseName: prefillMakeupOpp.courseName || '',
          idDotThi: prefillMakeupOpp.idDotThi || null,
          examBatchCode: prefillMakeupOpp.examBatchCode || '',
          examBatchName: prefillMakeupOpp.examBatchName || '',
          idThi: prefillMakeupOpp.idThi || null,
          examDate: prefillMakeupOpp.examDate || '',
          examStartDate: prefillMakeupOpp.examStartDate || prefillMakeupOpp.startDate || '',
          examEndDate: prefillMakeupOpp.examEndDate || prefillMakeupOpp.endDate || '',
          examPeriodStartDate: prefillMakeupOpp.examPeriodStartDate || prefillMakeupOpp.examStartDate || '',
          registrationDeadlineDate: prefillMakeupOpp.registrationDeadlineDate || prefillMakeupOpp.recommendedDeadlineDate || '',
          examPeriod: prefillMakeupOpp.examPeriod || '',
          examClassName: prefillMakeupOpp.examClassName || '',
          deferredTerm: prefillMakeupOpp.deferredTerm || '',
          deferredReason: prefillMakeupOpp.deferredReason || '',
        },
      });
    } else {
      setSelectedMakeupMap({});
    }
    setSelectedDeferKeys({});
    setManualDeferExams([]);
    const firstOpenBatch = upcomingBatches.find((b) => b.isRegistrationOpen !== false);
    if (firstOpenBatch) {
      setManualMakeupBatchId(firstOpenBatch.idDotThi);
    } else {
      setManualMakeupBatchId(null);
    }
  }, [visible, initialTab, prefillMakeupOpp, upcomingBatches]);

  const toggleDeferExam = (exam) => {
    if (exam.isDeferOpen === false) return;
    const key = String(exam.idThi || `${exam.courseCode}_${exam.examDate}`);
    setSelectedDeferKeys((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = exam;
      return next;
    });
  };

  const addManualDeferExam = () => {
    if (!manualDeferName.trim()) {
      Alert.alert('Thiếu tên môn', 'Vui lòng nhập tên học phần muốn xin hoãn thi.');
      return;
    }
    const parsedIso = parseFlexibleIso(manualDeferDate);
    if (parsedIso && parsedIso < getVnTodayIso()) {
      Alert.alert(
        'Hết hạn xin hoãn thi',
        `Môn thi ngày ${formatViIso(parsedIso)} đã qua. Chỉ tiếp nhận đơn xin hoãn đến hết ngày thi.`
      );
      return;
    }
    const item = {
      idThi: null,
      courseCode: manualDeferCode.trim().toUpperCase(),
      courseName: manualDeferName.trim(),
      examDate: parsedIso || manualDeferDate.trim() || 'Theo lịch thi',
      examBatchName: 'Nhập bổ sung',
    };
    setManualDeferExams((prev) => [...prev, item]);
    setManualDeferName('');
    setManualDeferCode('');
    setManualDeferDate('');
    setShowManualDefer(false);
  };

  const toggleDeferredCourse = (course) => {
    const key = course.courseCode || String(course.idMon || course.courseName);
    setSelectedMakeupMap((prev) => {
      const next = { ...prev };
      if (next[key]) {
        delete next[key];
        return next;
      }
      const openOpts = (course.upcomingOptions || []).filter((o) => o.isRegistrationOpen !== false);
      const firstOpt = openOpts[0];
      const fallbackBatch = upcomingBatches.find((b) => b.isRegistrationOpen !== false);
      const chosen = firstOpt || fallbackBatch;
      if (!chosen) {
        Alert.alert(
          'Đã hết hạn nộp đơn',
          course.closedReason ||
            'Hiện chưa có đợt thi nào còn hạn nộp đơn (trước thời điểm bắt đầu kỳ thi 14 ngày) cho học phần này.'
        );
        return prev;
      }
      next[key] = {
        idMon: course.idMon || firstOpt?.idMon || null,
        courseCode: course.courseCode || '',
        courseName: course.courseName || '',
        idDotThi: chosen.idDotThi || null,
        examBatchCode: chosen.examBatchCode || '',
        examBatchName: chosen.examBatchName || '',
        idThi: firstOpt?.idThi || null,
        examDate: firstOpt?.examDate || '',
        examStartDate: chosen.examStartDate || chosen.startDate || '',
        examEndDate: chosen.examEndDate || chosen.endDate || '',
        examPeriodStartDate: chosen.examPeriodStartDate || chosen.examStartDate || chosen.startDate || '',
        registrationDeadlineDate: chosen.registrationDeadlineDate || chosen.recommendedDeadlineDate || '',
        examPeriod: firstOpt?.examPeriod || '',
        examClassName: firstOpt?.examClassName || '',
        deferredTerm: course.deferredTerm || '',
        deferredReason: course.deferredReason || '',
      };
      return next;
    });
  };

  const selectBatchForCourse = (courseKey, opt) => {
    if (opt?.isRegistrationOpen === false) return;
    setSelectedMakeupMap((prev) => {
      const cur = prev[courseKey];
      if (!cur) return prev;
      return {
        ...prev,
        [courseKey]: {
          ...cur,
          idDotThi: opt.idDotThi || null,
          examBatchCode: opt.examBatchCode || '',
          examBatchName: opt.examBatchName || '',
          idThi: opt.idThi || null,
          examDate: opt.examDate || '',
          examStartDate: opt.examStartDate || opt.startDate || '',
          examEndDate: opt.examEndDate || opt.endDate || '',
          examPeriodStartDate: opt.examPeriodStartDate || opt.examStartDate || opt.startDate || '',
          registrationDeadlineDate: opt.registrationDeadlineDate || opt.recommendedDeadlineDate || '',
          examPeriod: opt.examPeriod || '',
          examClassName: opt.examClassName || '',
        },
      };
    });
  };

  const addManualMakeupCourse = () => {
    if (!manualMakeupName.trim()) {
      Alert.alert('Thiếu tên môn', 'Vui lòng nhập tên học phần đăng ký thi ghép.');
      return;
    }
    const chosenBatch =
      upcomingBatches.find((b) => b.idDotThi === manualMakeupBatchId && b.isRegistrationOpen !== false) ||
      upcomingBatches.find((b) => b.isRegistrationOpen !== false);
    if (!chosenBatch) {
      Alert.alert(
        'Đã hết hạn nộp đơn',
        'Các đợt thi hiện tại đều đã quá hạn nộp đơn đăng ký thi ghép (quy định trước ngày bắt đầu kỳ thi 14 ngày).'
      );
      return;
    }
    const key = manualMakeupCode.trim().toUpperCase() || `manual_${Date.now()}`;
    setSelectedMakeupMap((prev) => ({
      ...prev,
      [key]: {
        idMon: null,
        courseCode: manualMakeupCode.trim().toUpperCase(),
        courseName: manualMakeupName.trim(),
        idDotThi: chosenBatch.idDotThi || null,
        examBatchCode: chosenBatch.examBatchCode || '',
        examBatchName: chosenBatch.examBatchName || 'Đợt thi sắp tới',
        idThi: null,
        examDate: '',
        examStartDate: chosenBatch.startDate || '',
        examEndDate: chosenBatch.endDate || '',
        examPeriodStartDate: chosenBatch.examPeriodStartDate || chosenBatch.startDate || '',
        registrationDeadlineDate: chosenBatch.registrationDeadlineDate || chosenBatch.recommendedDeadlineDate || '',
        examPeriod: '',
        examClassName: '',
        deferredTerm: '',
        deferredReason: makeupNote.trim(),
      },
    }));
    setManualMakeupName('');
    setManualMakeupCode('');
    setShowManualMakeup(false);
  };

  const selectedDeferList = useMemo(
    () => [...Object.values(selectedDeferKeys), ...manualDeferExams],
    [selectedDeferKeys, manualDeferExams]
  );

  const selectedMakeupList = useMemo(
    () => Object.values(selectedMakeupMap),
    [selectedMakeupMap]
  );

  const handleAttachmentMessage = (event) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data || '{}');
      if (msg.type === 'attachment' && msg.base64) {
        if (attachments.length >= 3) {
          Alert.alert('Tối đa 3 ảnh', 'Mỗi hồ sơ đính kèm tối đa 3 ảnh minh chứng.');
          return;
        }
        setAttachments((prev) => [...prev, { name: msg.name || 'minh_chung.jpg', base64: msg.base64 }]);
      }
    } catch (_e) {}
  };

  const handleSubmit = async () => {
    const activeService = tab === 'defer' ? deferService : makeupService;
    if (!activeService) {
      Alert.alert('Thông báo', 'Thủ tục này hiện chưa được kích hoạt trên máy chủ.');
      return;
    }

    if (!phone.trim()) {
      Alert.alert('Thiếu số điện thoại', 'Vui lòng kiểm tra hoặc nhập số điện thoại liên hệ.');
      return;
    }

    const chosenExams = tab === 'defer' ? selectedDeferList : selectedMakeupList;
    if (chosenExams.length === 0) {
      Alert.alert(
        'Chưa chọn môn thi',
        tab === 'defer'
          ? 'Vui lòng chọn ít nhất 1 học phần muốn xin hoãn thi.'
          : 'Vui lòng chọn ít nhất 1 học phần và đợt thi muốn đăng ký thi ghép.'
      );
      return;
    }

    const combinedReason = [deferReason, deferReasonDetail.trim()].filter(Boolean).join(' — ');
    if (tab === 'defer' && !combinedReason) {
      Alert.alert('Thiếu lý do', 'Vui lòng chọn hoặc nhập lý do xin hoãn thi.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        serviceId: activeService.id,
        studentPhone: phone.trim(),
        studentEmail: email.trim(),
        deliveryMethod: 'digital_pdf',
        attachmentsBase64: tab === 'defer' ? attachments : [],
        formData:
          tab === 'defer'
            ? {
                selectedExams: chosenExams,
                reason: combinedReason,
                ...(extraNote.trim() ? { extraNote: extraNote.trim() } : {}),
              }
            : {
                selectedExams: chosenExams,
                deferredReason: makeupNote.trim() || chosenExams.map((e) => e.deferredTerm).filter(Boolean).join('; '),
                ...(extraNote.trim() ? { extraNote: extraNote.trim() } : {}),
              },
      };

      const res = await createOneStopRequest(payload);
      if (!res.success) {
        if (res.code === 'SURVEY_REQUIRED') {
          Alert.alert(
            'Yêu cầu hoàn thành khảo sát',
            res.message || 'Vui lòng hoàn thành đợt khảo sát bắt buộc trước khi nộp hồ sơ.',
            [
              { text: 'Để sau', style: 'cancel' },
              {
                text: 'Làm khảo sát ngay',
                onPress: () => {
                  onClose?.();
                  onSurveyRequired?.();
                },
              },
            ]
          );
          return;
        }
        if (res.code === 'MAKEUP_DEADLINE_PASSED' || res.code === 'DEFER_DEADLINE_PASSED') {
          Alert.alert('Đã hết hạn nộp đơn', res.message);
          return;
        }
        Alert.alert('Chưa thể nộp hồ sơ', res.message);
        return;
      }

      Alert.alert('Thành công', res.message);
      onSubmitted?.(res.data);
      onClose?.();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <SafeAreaProvider>
        <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
          {/* HEADER */}
          <View style={styles.header}>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color="#334155" />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={styles.headerTitle}>Hoãn Thi &amp; Đăng Ký Thi Ghép</Text>
              <Text style={styles.headerSub}>Phòng Đào tạo • Hỗ trợ chọn nhiều môn trên 1 đơn</Text>
            </View>
          </View>

          {/* 2-TAB SWITCHER */}
          <View style={styles.tabWrap}>
            <TouchableOpacity
              style={[styles.tabBtn, tab === 'defer' && styles.tabBtnActive]}
              onPress={() => setTab('defer')}
            >
              <Ionicons
                name="calendar-clear-outline"
                size={15}
                color={tab === 'defer' ? '#fff' : '#475569'}
              />
              <Text style={[styles.tabTxt, tab === 'defer' && styles.tabTxtActive]}>
                Xin hoãn thi
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.tabBtn, tab === 'makeup' && styles.tabBtnActive]}
              onPress={() => setTab('makeup')}
            >
              <Ionicons
                name="calendar-outline"
                size={15}
                color={tab === 'makeup' ? '#fff' : '#475569'}
              />
              <Text style={[styles.tabTxt, tab === 'makeup' && styles.tabTxtActive]}>
                Đăng ký thi ghép
              </Text>
              {deferredCourses.length > 0 && (
                <View style={[styles.countPill, tab === 'makeup' && { backgroundColor: '#fff' }]}>
                  <Text style={[styles.countPillTxt, tab === 'makeup' && { color: Colors.primary }]}>
                    {deferredCourses.length}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
          </View>

          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          >
            <ScrollView
              contentContainerStyle={{ padding: 16, paddingBottom: 28 }}
              keyboardShouldPersistTaps="handled"
            >
              {/* QUY TRÌNH 3 CẤP */}
              <View style={styles.flowBanner}>
                <Ionicons name="git-branch-outline" size={16} color="#166534" />
                <Text style={styles.flowTxt}>
                  Quy trình: <Text style={{ fontWeight: '700' }}>SV → GVCN → BCN Khoa → Phòng Đào tạo</Text>
                </Text>
              </View>

              {/* HỒ SƠ SINH VIÊN ĐẦY ĐỦ */}
              <View style={styles.profileCard}>
                <Text style={styles.profileTitle}>Thông tin sinh viên</Text>
                <Text style={styles.profileLine}>
                  Họ tên: <Text style={styles.bold}>{studentProfile?.fullName || user?.fullName || ''}</Text>
                  {studentProfile?.dob ? ` • NS: ${studentProfile.dob}` : ''}
                </Text>
                <Text style={styles.profileLine}>
                  Mã SV: <Text style={styles.bold}>{studentProfile?.studentCode || user?.username || ''}</Text>
                  {studentProfile?.idCard ? ` • CCCD: ${studentProfile.idCard}` : ''}
                </Text>
                <Text style={styles.profileLine}>
                  Lớp: <Text style={styles.bold}>{studentProfile?.className || user?.className || '—'}</Text>
                  {studentProfile?.cohort ? ` • Khóa ${studentProfile.cohort}` : ''}
                  {studentProfile?.educationSystem ? ` • ${studentProfile.educationSystem}` : ''}
                </Text>
                {(studentProfile?.majorName || studentProfile?.facultyName) ? (
                  <Text style={styles.profileLine}>
                    Ngành/Khoa:{' '}
                    <Text style={styles.bold}>
                      {[studentProfile?.majorName, studentProfile?.facultyName].filter(Boolean).join(' — ')}
                    </Text>
                  </Text>
                ) : null}

                <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.miniLbl}>Số điện thoại *</Text>
                    <TextInput
                      style={styles.input}
                      value={phone}
                      onChangeText={setPhone}
                      keyboardType="phone-pad"
                      placeholder="Nhập SĐT..."
                    />
                  </View>
                  <View style={{ flex: 1.3 }}>
                    <Text style={styles.miniLbl}>Email *</Text>
                    <TextInput
                      style={styles.input}
                      value={email}
                      onChangeText={setEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      placeholder="...@tuaf.edu.vn"
                    />
                  </View>
                </View>
              </View>

              {/* ================= TAB 1: XIN HOÃN THI ================= */}
              {tab === 'defer' ? (
                <View>
                  <View style={styles.deadlineRuleBanner}>
                    <Ionicons name="time-outline" size={16} color="#b45309" style={{ marginTop: 1 }} />
                    <Text style={styles.deadlineRuleTxt}>
                      Hạn nộp đơn xin hoãn thi: <Text style={{ fontWeight: '800' }}>đến hết ngày thi (23:59)</Text>.
                    </Text>
                  </View>

                  <View style={styles.secRow}>
                    <Text style={styles.secTitle}>
                      1. Chọn các môn xin hoãn thi ({selectedDeferList.length} môn)
                    </Text>
                    <TouchableOpacity onPress={() => setShowManualDefer((v) => !v)}>
                      <Text style={styles.linkTxt}>+ Thêm môn</Text>
                    </TouchableOpacity>
                  </View>

                  {deferrableExams.length === 0 ? (
                    <View style={styles.emptyBox}>
                      <Text style={styles.emptyTxt}>
                        Hiện chưa có lịch thi sắp tới trên hệ thống. Bạn có thể bấm "+ Thêm môn" ở trên để tự nhập môn muốn xin hoãn.
                      </Text>
                    </View>
                  ) : (
                    deferrableExams.map((ex, idx) => {
                      const key = String(ex.idThi || `${ex.courseCode}_${ex.examDate}`);
                      const isOpen = ex.isDeferOpen !== false;
                      const checked = isOpen && Boolean(selectedDeferKeys[key]);
                      const examVi = formatViIso(ex.examDate);
                      return (
                        <TouchableOpacity
                          key={`${key}_${idx}`}
                          style={[
                            styles.examCard,
                            checked && styles.examCardChecked,
                            !isOpen && styles.examCardLocked,
                          ]}
                          disabled={!isOpen}
                          onPress={() => toggleDeferExam(ex)}
                          activeOpacity={0.8}
                        >
                          <Ionicons
                            name={!isOpen ? 'lock-closed' : checked ? 'checkbox' : 'square-outline'}
                            size={20}
                            color={!isOpen ? '#dc2626' : checked ? Colors.primary : '#94a3b8'}
                          />
                          <View style={{ flex: 1 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <Text style={[styles.examName, !isOpen && { color: '#64748b' }]}>
                                {ex.courseName} {ex.courseCode ? `(${ex.courseCode})` : ''}
                              </Text>
                              {!isOpen ? (
                                <View style={styles.closedBadge}>
                                  <Text style={styles.closedBadgeTxt}>Hết hạn</Text>
                                </View>
                              ) : ex.daysUntilExam === 0 ? (
                                <View style={styles.urgentBadge}>
                                  <Text style={styles.urgentBadgeTxt}>Hạn cuối hôm nay</Text>
                                </View>
                              ) : null}
                            </View>
                            <Text style={styles.examMeta}>
                              📅 {examVi || 'Chưa rõ ngày'}
                              {ex.examPeriod ? ` • ${ex.examPeriod}` : ''}
                              {ex.examRoom ? ` • Phòng ${ex.examRoom}` : ''}
                              {ex.sbd ? ` • SBD ${ex.sbd}` : ''}
                            </Text>
                            {ex.examBatchName ? (
                              <Text style={styles.examBatch}>{ex.examBatchName}</Text>
                            ) : null}
                            {!isOpen ? (
                              <Text style={styles.closedReasonTxt}>
                                {ex.deferClosedReason || `Quá ngày thi ${examVi} — không thể xin hoãn thi.`}
                              </Text>
                            ) : examVi ? (
                              <Text
                                style={[
                                  styles.openDeadlineTxt,
                                  ex.daysUntilExam === 0 && { color: '#dc2626' },
                                ]}
                              >
                                {ex.daysUntilExam === 0
                                  ? `Hạn nộp: hết hôm nay (${examVi})`
                                  : `Hạn xin hoãn: hết ngày ${examVi}${ex.daysUntilExam != null ? ` (còn ${ex.daysUntilExam} ngày)` : ''}`}
                              </Text>
                            ) : null}
                          </View>
                        </TouchableOpacity>
                      );
                    })
                  )}

                  {manualDeferExams.map((m, i) => (
                    <View key={`mdef_${i}`} style={[styles.examCard, styles.examCardChecked]}>
                      <Ionicons name="checkmark-circle" size={20} color={Colors.primary} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.examName}>
                          {m.courseName} {m.courseCode ? `(${m.courseCode})` : ''}
                        </Text>
                        <Text style={styles.examMeta}>Ngày thi: {m.examDate}</Text>
                      </View>
                      <TouchableOpacity
                        onPress={() => setManualDeferExams((prev) => prev.filter((_, idx) => idx !== i))}
                      >
                        <Ionicons name="trash-outline" size={18} color="#dc2626" />
                      </TouchableOpacity>
                    </View>
                  ))}

                  {showManualDefer && (
                    <View style={styles.manualBox}>
                      <Text style={styles.miniLbl}>Tên học phần *</Text>
                      <TextInput
                        style={styles.input}
                        value={manualDeferName}
                        onChangeText={setManualDeferName}
                        placeholder="VD: Tiếng Anh 1"
                      />
                      <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
                        <TextInput
                          style={[styles.input, { flex: 1 }]}
                          value={manualDeferCode}
                          onChangeText={setManualDeferCode}
                          placeholder="Mã HP (VD: NN703011)"
                        />
                        <TextInput
                          style={[styles.input, { flex: 1 }]}
                          value={manualDeferDate}
                          onChangeText={setManualDeferDate}
                          placeholder="Ngày thi (DD/MM/YYYY)"
                        />
                      </View>
                      <TouchableOpacity style={styles.addBtn} onPress={addManualDeferExam}>
                        <Text style={styles.addBtnTxt}>Thêm vào đơn</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  <Text style={[styles.secTitle, { marginTop: 14 }]}>2. Lý do xin hoãn thi *</Text>
                  <View style={styles.chipRow}>
                    {DEFER_REASONS.map((r) => {
                      const active = deferReason === r;
                      return (
                        <TouchableOpacity
                          key={r}
                          style={[styles.chip, active && styles.chipActive]}
                          onPress={() => setDeferReason(r)}
                        >
                          <Text style={[styles.chipTxt, active && styles.chipTxtActive]}>{r}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                  <TextInput
                    style={[styles.input, { marginTop: 8, minHeight: 62, textAlignVertical: 'top' }]}
                    multiline
                    value={deferReasonDetail}
                    onChangeText={setDeferReasonDetail}
                    placeholder="Mô tả cụ thể thêm (nếu có)..."
                  />

                  {/* ĐÍNH KÈM ẢNH MINH CHỨNG */}
                  <Text style={[styles.secTitle, { marginTop: 14 }]}>
                    3. Ảnh minh chứng ({attachments.length}/3 — giấy ra viện / xác nhận y tế)
                  </Text>
                  <View style={{ height: 52 }}>
                    <WebView
                      originWhitelist={['*']}
                      source={{ html: ATTACHMENT_PICKER_HTML }}
                      onMessage={handleAttachmentMessage}
                      scrollEnabled={false}
                      javaScriptEnabled
                      style={{ flex: 1, backgroundColor: 'transparent' }}
                    />
                  </View>
                  {attachments.length > 0 && (
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                      {attachments.map((att, idx) => (
                        <View key={idx} style={styles.attThumbWrap}>
                          <Image source={{ uri: att.base64 }} style={styles.attThumb} />
                          <TouchableOpacity
                            style={styles.attDel}
                            onPress={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            <Ionicons name="close-circle" size={18} color="#dc2626" />
                          </TouchableOpacity>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              ) : (
                /* ================= TAB 2: ĐĂNG KÝ THI GHÉP ================= */
                <View>
                  <View style={styles.deadlineRuleBanner}>
                    <Ionicons name="time-outline" size={16} color="#b45309" style={{ marginTop: 1 }} />
                    <Text style={styles.deadlineRuleTxt}>
                      Hạn nộp đơn thi ghép: <Text style={{ fontWeight: '800' }}>trước ngày bắt đầu kỳ thi 14 ngày</Text>.
                    </Text>
                  </View>

                  <View style={styles.secRow}>
                    <Text style={styles.secTitle}>
                      1. Chọn môn &amp; đợt thi ghép ({selectedMakeupList.length} môn)
                    </Text>
                    <TouchableOpacity onPress={() => setShowManualMakeup((v) => !v)}>
                      <Text style={styles.linkTxt}>+ Thêm môn</Text>
                    </TouchableOpacity>
                  </View>

                  {deferredCourses.length === 0 ? (
                    <View style={styles.emptyBox}>
                      <Text style={styles.emptyTxt}>
                        Hiện chưa ghi nhận môn hoãn thi trên hệ thống. Bạn có thể bấm "+ Thêm môn" để chọn môn và đợt thi sắp mở bên dưới.
                      </Text>
                    </View>
                  ) : (
                    deferredCourses.map((course, idx) => {
                      const key = course.courseCode || String(course.idMon || course.courseName);
                      const selectedEntry = selectedMakeupMap[key];
                      const checked = Boolean(selectedEntry);
                      const batchChoices =
                        (course.upcomingOptions || []).length > 0
                          ? course.upcomingOptions
                          : upcomingBatches.slice(0, 6);
                      const openChoices = batchChoices.filter((o) => o.isRegistrationOpen !== false);
                      const closedChoices = batchChoices.filter((o) => o.isRegistrationOpen === false);
                      const canRegisterCourse = openChoices.length > 0;
                      const deadlineIso = course.registrationDeadlineDate || course.recommendedDeadlineDate || '';
                      const startIso = course.examPeriodStartDate || course.estimatedExamDate || '';

                      return (
                        <View
                          key={`${key}_${idx}`}
                          style={[
                            styles.makeupCard,
                            checked && styles.examCardChecked,
                            !canRegisterCourse && !course.alreadySubmitted && styles.examCardLocked,
                          ]}
                        >
                          <TouchableOpacity
                            style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}
                            disabled={!canRegisterCourse}
                            onPress={() => toggleDeferredCourse(course)}
                            activeOpacity={0.8}
                          >
                            <Ionicons
                              name={
                                !canRegisterCourse
                                  ? 'lock-closed'
                                  : checked
                                  ? 'checkbox'
                                  : 'square-outline'
                              }
                              size={20}
                              color={!canRegisterCourse ? '#dc2626' : checked ? Colors.primary : '#94a3b8'}
                            />
                            <View style={{ flex: 1 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <Text style={[styles.examName, !canRegisterCourse && { color: '#64748b' }]}>
                                  {course.courseName} {course.courseCode ? `(${course.courseCode})` : ''}
                                </Text>
                                {course.alreadySubmitted ? (
                                  <View style={{ backgroundColor: '#dcfce7', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#15803d' }}>Đã nộp đơn</Text>
                                  </View>
                                ) : !canRegisterCourse ? (
                                  <View style={styles.closedBadge}>
                                    <Text style={styles.closedBadgeTxt}>Hết hạn đợt hiện tại</Text>
                                  </View>
                                ) : null}
                              </View>
                              <Text style={styles.examMeta}>
                                Đã hoãn: {course.deferredTerm || 'Đợt trước'}
                                {course.source === 'app_request' ? ' • Từ đơn trên App' : ''}
                              </Text>
                              {!course.alreadySubmitted && canRegisterCourse && deadlineIso ? (
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: '700',
                                    color:
                                      course.urgency === 'critical' || course.urgency === 'urgent'
                                        ? '#dc2626'
                                        : '#15803d',
                                    marginTop: 3,
                                  }}
                                >
                                  {course.daysUntilDeadline === 0
                                    ? `⚠️ Hạn chót hôm nay (${formatViIso(deadlineIso)})`
                                    : `Hạn nộp: ${formatViIso(deadlineIso)}${
                                        course.daysUntilDeadline != null ? ` (còn ${course.daysUntilDeadline} ngày)` : ''
                                      }`}
                                  {startIso ? ` • Thi từ ${formatViIso(startIso)}` : ''}
                                </Text>
                              ) : !course.alreadySubmitted && !canRegisterCourse ? (
                                <Text style={styles.closedReasonTxt}>
                                  {course.closedReason || 'Các đợt thi hiện có đều đã quá hạn nộp đơn (trước kỳ thi 14 ngày).'}
                                </Text>
                              ) : null}
                            </View>
                          </TouchableOpacity>

                          {(checked || !canRegisterCourse) && batchChoices.length > 0 && (
                            <View style={{ marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: checked ? '#dcfce7' : '#e2e8f0' }}>
                              <Text style={styles.miniLbl}>
                                {canRegisterCourse
                                  ? 'Chọn đợt thi / ca thi muốn ghép:'
                                  : 'Trạng thái các đợt thi liên quan:'}
                              </Text>
                              {[...openChoices.slice(0, 4), ...closedChoices.slice(0, 2)].map((opt, bIdx) => {
                                const isOptOpen = opt.isRegistrationOpen !== false;
                                const isOptActive =
                                  isOptOpen &&
                                  selectedEntry?.idDotThi === opt.idDotThi &&
                                  (selectedEntry?.idThi || null) === (opt.idThi || null);
                                const optStartIso = opt.examPeriodStartDate || opt.examStartDate || opt.startDate || '';
                                const optEndIso = opt.examEndDate || opt.endDate || '';
                                const optDeadlineIso = opt.registrationDeadlineDate || opt.recommendedDeadlineDate || '';
                                return (
                                  <TouchableOpacity
                                    key={`${opt.idDotThi}_${opt.idThi || bIdx}`}
                                    style={[
                                      styles.batchOpt,
                                      isOptActive && styles.batchOptActive,
                                      !isOptOpen && styles.batchOptLocked,
                                    ]}
                                    disabled={!isOptOpen}
                                    onPress={() => selectBatchForCourse(key, opt)}
                                  >
                                    <Ionicons
                                      name={
                                        !isOptOpen
                                          ? 'lock-closed'
                                          : isOptActive
                                          ? 'radio-button-on'
                                          : 'radio-button-off'
                                      }
                                      size={16}
                                      color={!isOptOpen ? '#dc2626' : isOptActive ? Colors.primary : '#64748b'}
                                    />
                                    <View style={{ flex: 1 }}>
                                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                        <Text
                                          style={[
                                            styles.batchOptName,
                                            isOptActive && { color: Colors.primary },
                                            !isOptOpen && { color: '#64748b' },
                                          ]}
                                        >
                                          {opt.examBatchName}
                                        </Text>
                                        {!isOptOpen ? (
                                          <View style={styles.closedBadge}>
                                            <Text style={styles.closedBadgeTxt}>Hết hạn</Text>
                                          </View>
                                        ) : null}
                                      </View>
                                      <Text style={styles.batchOptMeta}>
                                        {optStartIso
                                          ? `Kỳ thi: ${formatViIso(optStartIso)}${optEndIso ? ` → ${formatViIso(optEndIso)}` : ''}`
                                          : ''}
                                        {opt.examDate
                                          ? `${optStartIso ? ' • ' : ''}Ngày thi: ${formatViIso(opt.examDate)}${opt.examPeriod ? ` (${opt.examPeriod})` : ''}`
                                          : ''}
                                        {opt.examClassName ? `\nLớp HP: ${opt.examClassName}` : ''}
                                      </Text>
                                      {!isOptOpen ? (
                                        <Text style={styles.closedReasonTxt}>
                                          {opt.closedReason ||
                                            (optDeadlineIso
                                              ? `Hạn nộp: ${formatViIso(optDeadlineIso)} (trước kỳ thi 14 ngày).`
                                              : 'Quá hạn nộp (trước kỳ thi 14 ngày).')}
                                        </Text>
                                      ) : optDeadlineIso ? (
                                        <Text
                                          style={[
                                            styles.openDeadlineTxt,
                                            (opt.urgency === 'critical' || opt.urgency === 'urgent') && { color: '#dc2626' },
                                          ]}
                                        >
                                          {opt.daysUntilDeadline === 0
                                            ? `⚠️ Hạn chót hôm nay (${formatViIso(optDeadlineIso)})`
                                            : `Hạn nộp: ${formatViIso(optDeadlineIso)}${
                                                opt.daysUntilDeadline != null ? ` (còn ${opt.daysUntilDeadline} ngày)` : ''
                                              }`}
                                        </Text>
                                      ) : null}
                                    </View>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          )}
                        </View>
                      );
                    })
                  )}

                  {/* Các môn thi ghép thêm thủ công */}
                  {selectedMakeupList
                    .filter(
                      (item) =>
                        !deferredCourses.some(
                          (c) => (c.courseCode || String(c.idMon || c.courseName)) === (item.courseCode || String(item.idMon || item.courseName))
                        )
                    )
                    .map((item, idx) => (
                      <View key={`mm_${idx}`} style={[styles.examCard, styles.examCardChecked]}>
                        <Ionicons name="checkmark-circle" size={20} color={Colors.primary} />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.examName}>
                            {item.courseName} {item.courseCode ? `(${item.courseCode})` : ''}
                          </Text>
                          <Text style={styles.examBatch}>Đợt: {item.examBatchName}</Text>
                        </View>
                        <TouchableOpacity
                          onPress={() =>
                            setSelectedMakeupMap((prev) => {
                              const next = { ...prev };
                              for (const k of Object.keys(next)) {
                                if (next[k] === item) delete next[k];
                              }
                              return next;
                            })
                          }
                        >
                          <Ionicons name="trash-outline" size={18} color="#dc2626" />
                        </TouchableOpacity>
                      </View>
                    ))}

                  {showManualMakeup && (
                    <View style={styles.manualBox}>
                      <Text style={styles.miniLbl}>Tên học phần cần thi ghép *</Text>
                      <TextInput
                        style={styles.input}
                        value={manualMakeupName}
                        onChangeText={setManualMakeupName}
                        placeholder="VD: Kinh tế vi mô"
                      />
                      <Text style={[styles.miniLbl, { marginTop: 6 }]}>Mã học phần (nếu nhớ)</Text>
                      <TextInput
                        style={styles.input}
                        value={manualMakeupCode}
                        onChangeText={setManualMakeupCode}
                        placeholder="VD: KN703051"
                      />
                      {upcomingBatches.length > 0 && (
                        <View style={{ marginTop: 8 }}>
                          <Text style={styles.miniLbl}>Chọn đợt thi sắp mở:</Text>
                          {upcomingBatches.slice(0, 6).map((b) => {
                            const isBatchOpen = b.isRegistrationOpen !== false;
                            const active = isBatchOpen && manualMakeupBatchId === b.idDotThi;
                            const bDeadlineIso = b.registrationDeadlineDate || b.recommendedDeadlineDate || '';
                            return (
                              <TouchableOpacity
                                key={b.idDotThi}
                                style={[
                                  styles.batchOpt,
                                  active && styles.batchOptActive,
                                  !isBatchOpen && styles.batchOptLocked,
                                ]}
                                disabled={!isBatchOpen}
                                onPress={() => setManualMakeupBatchId(b.idDotThi)}
                              >
                                <Ionicons
                                  name={
                                    !isBatchOpen
                                      ? 'lock-closed'
                                      : active
                                      ? 'radio-button-on'
                                      : 'radio-button-off'
                                  }
                                  size={16}
                                  color={!isBatchOpen ? '#dc2626' : active ? Colors.primary : '#64748b'}
                                />
                                <View style={{ flex: 1 }}>
                                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <Text style={[styles.batchOptName, !isBatchOpen && { color: '#64748b' }]}>
                                      {b.examBatchName}
                                    </Text>
                                    {!isBatchOpen ? (
                                      <View style={styles.closedBadge}>
                                        <Text style={styles.closedBadgeTxt}>Hết hạn</Text>
                                      </View>
                                    ) : null}
                                  </View>
                                  <Text style={styles.batchOptMeta}>
                                    HK{b.hocKy} ({b.namHoc}) • {formatViIso(b.startDate)} → {formatViIso(b.endDate)}
                                  </Text>
                                  {!isBatchOpen ? (
                                    <Text style={styles.closedReasonTxt}>
                                      {b.closedReason ||
                                        (bDeadlineIso
                                          ? `Hạn nộp: ${formatViIso(bDeadlineIso)} (trước kỳ thi 14 ngày).`
                                          : 'Quá hạn nộp đơn.')}
                                    </Text>
                                  ) : bDeadlineIso ? (
                                    <Text style={styles.openDeadlineTxt}>
                                      Hạn nộp: {formatViIso(bDeadlineIso)}
                                      {b.daysUntilDeadline != null ? ` (còn ${b.daysUntilDeadline} ngày)` : ''}
                                    </Text>
                                  ) : null}
                                </View>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      )}
                      <TouchableOpacity style={styles.addBtn} onPress={addManualMakeupCourse}>
                        <Text style={styles.addBtnTxt}>Thêm vào đơn</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  <Text style={[styles.secTitle, { marginTop: 12 }]}>
                    2. Ghi chú thêm cho Phòng Đào tạo (không bắt buộc)
                  </Text>
                  <TextInput
                    style={styles.input}
                    value={makeupNote}
                    onChangeText={setMakeupNote}
                    placeholder="VD: Đã được duyệt hoãn thi HK2 năm trước..."
                  />
                </View>
              )}

              {/* CHỮ KÝ ĐIỆN TỬ */}
              <View style={styles.sigCard}>
                <View style={styles.secRow}>
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0f172a' }}>
                    ✍️ Chữ ký điện tử của bạn
                  </Text>
                  <TouchableOpacity onPress={onOpenSignature}>
                    <Text style={styles.linkTxt}>
                      {mySignature ? 'Đổi chữ ký' : '+ Tạo chữ ký ngay'}
                    </Text>
                  </TouchableOpacity>
                </View>
                {mySignature?.signatureDataUri ? (
                  <Image
                    source={{ uri: mySignature.signatureDataUri }}
                    style={{ width: 150, height: 46, marginTop: 6, alignSelf: 'center' }}
                    resizeMode="contain"
                  />
                ) : (
                  <Text style={{ fontSize: 11.5, color: '#64748b', marginTop: 4 }}>
                    Chưa có chữ ký lưu sẵn — bấm "+ Tạo chữ ký ngay" để vẽ tay hoặc tải ảnh lên.
                  </Text>
                )}
              </View>
            </ScrollView>

            {/* SUBMIT FOOTER */}
            <View style={styles.footer}>
              <TouchableOpacity
                style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
                disabled={submitting}
                onPress={handleSubmit}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Ionicons name="paper-plane" size={16} color="#fff" />
                )}
                <Text style={styles.submitBtnTxt}>
                  {submitting
                    ? 'Đang gửi đơn...'
                    : tab === 'defer'
                    ? `Ký & Gửi Đơn Hoãn Thi (${selectedDeferList.length} môn)`
                    : `Ký & Gửi Đơn Thi Ghép (${selectedMakeupList.length} môn)`}
                </Text>
              </TouchableOpacity>
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f8fafc' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 17, fontWeight: '800', color: '#0f172a' },
  headerSub: { fontSize: 11.5, color: '#64748b', marginTop: 1 },
  tabWrap: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    marginHorizontal: 16,
    marginTop: 10,
    padding: 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 9,
  },
  tabBtnActive: { backgroundColor: Colors.primary },
  tabTxt: { fontSize: 13, fontWeight: '700', color: '#475569' },
  tabTxtActive: { color: '#fff' },
  countPill: {
    backgroundColor: '#dc2626',
    borderRadius: 9,
    minWidth: 17,
    height: 17,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countPillTxt: { fontSize: 10, fontWeight: '800', color: '#fff' },
  flowBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#bbf7d0',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  flowTxt: { flex: 1, fontSize: 11.5, color: '#166534', lineHeight: 16 },
  profileCard: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  profileTitle: { fontSize: 12, fontWeight: '800', color: Colors.primary, marginBottom: 6, textTransform: 'uppercase' },
  profileLine: { fontSize: 12.5, color: '#334155', marginBottom: 3 },
  bold: { fontWeight: '700', color: '#0f172a' },
  miniLbl: { fontSize: 11, fontWeight: '700', color: '#475569', marginBottom: 4 },
  input: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    color: '#0f172a',
  },
  secRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  secTitle: { fontSize: 13, fontWeight: '800', color: '#0f172a' },
  linkTxt: { fontSize: 12.5, fontWeight: '700', color: Colors.primary },
  emptyBox: {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 10,
  },
  emptyTxt: { fontSize: 12.5, color: '#64748b', lineHeight: 18 },
  examCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#fff',
    borderRadius: 11,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  makeupCard: {
    backgroundColor: '#fff',
    borderRadius: 11,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  examCardChecked: { backgroundColor: '#f0fdf4', borderColor: '#86efac' },
  examCardLocked: { backgroundColor: '#f8fafc', borderColor: '#fecaca', opacity: 0.78 },
  deadlineRuleBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  deadlineRuleTxt: { flex: 1, fontSize: 12, color: '#92400e', lineHeight: 17 },
  closedBadge: {
    backgroundColor: '#fee2e2',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  closedBadgeTxt: { fontSize: 10, fontWeight: '800', color: '#b91c1c' },
  urgentBadge: {
    backgroundColor: '#ffedd5',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  urgentBadgeTxt: { fontSize: 10, fontWeight: '800', color: '#c2410c' },
  closedReasonTxt: { fontSize: 11, fontWeight: '600', color: '#b91c1c', marginTop: 4, lineHeight: 15 },
  openDeadlineTxt: { fontSize: 11, fontWeight: '700', color: '#15803d', marginTop: 3 },
  batchOptLocked: { backgroundColor: '#f8fafc', borderColor: '#fecaca', opacity: 0.76 },
  examName: { fontSize: 13.5, fontWeight: '700', color: '#0f172a' },
  examMeta: { fontSize: 11.5, color: '#475569', marginTop: 3 },
  examBatch: { fontSize: 11, color: '#0369a1', fontWeight: '600', marginTop: 3 },
  batchOpt: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 9,
    borderRadius: 9,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginTop: 6,
  },
  batchOptActive: { borderColor: Colors.primary, backgroundColor: '#ecfdf5' },
  batchOptName: { fontSize: 12, fontWeight: '700', color: '#0f172a' },
  batchOptMeta: { fontSize: 11, color: '#475569', marginTop: 2 },
  manualBox: {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  addBtn: {
    marginTop: 10,
    backgroundColor: Colors.primary,
    borderRadius: 8,
    paddingVertical: 9,
    alignItems: 'center',
  },
  addBtnTxt: { color: '#fff', fontWeight: '800', fontSize: 13 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  chipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  chipTxt: { fontSize: 12, fontWeight: '600', color: '#334155' },
  chipTxtActive: { color: '#fff' },
  attThumbWrap: { position: 'relative' },
  attThumb: { width: 72, height: 72, borderRadius: 8, borderWidth: 1, borderColor: '#cbd5e1' },
  attDel: { position: 'absolute', top: -6, right: -6, backgroundColor: '#fff', borderRadius: 9 },
  sigCard: {
    marginTop: 14,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  footer: {
    backgroundColor: '#fff',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.primary,
    paddingVertical: 13,
    borderRadius: 12,
  },
  submitBtnTxt: { color: '#fff', fontSize: 14.5, fontWeight: '800' },
});
