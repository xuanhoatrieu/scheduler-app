import { Ionicons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  getClassAttendanceExportConfig,
  getClassStudents,
  getSessionAttendance,
  submitSessionAttendance,
} from '../../services/api';
import { Colors } from '../../theme/colors';

const STATUS_CONFIG = {
  present: { label: 'Có mặt', color: '#2e7d32', bg: '#e8f5e9', border: '#a5d6a7' },
  absent: { label: 'Vắng', color: '#c62828', bg: '#ffebee', border: '#ef9a9a' },
  excused: { label: 'Phép', color: '#f57f17', bg: '#fffde7', border: '#fff59d' },
  late: { label: 'Muộn', color: '#e65100', bg: '#fff3e0', border: '#ffcc80' },
};

const SHOW_SAVE_BUTTON = true;

const parsePeriodCount = (periodText, fallback = 3) => {
  if (!periodText) return fallback;
  const m = String(periodText).match(/(\d{1,2})\s*[-–]\s*(\d{1,2})/);
  if (m) {
    const s = parseInt(m[1], 10);
    const e = parseInt(m[2], 10);
    if (!isNaN(s) && !isNaN(e) && e >= s) return Math.min(10, Math.max(1, e - s + 1));
  }
  return fallback;
};

export default function StudentAttendanceScreen({ route, navigation, schedule, targetDate, onClose }) {
  const insets = useSafeAreaInsets();
  const currentSchedule = schedule || route?.params?.schedule;
  const sessionDate = targetDate || route?.params?.date || new Date().toISOString().split('T')[0];

  const [students, setStudents] = useState([]);
  const [sessionPeriods, setSessionPeriods] = useState(
    parsePeriodCount(currentSchedule?.periodText, 3)
  );
  const [totalCoursePeriods, setTotalCoursePeriods] = useState(
    (Number(currentSchedule?.credits) || 3) * 15
  );
  const [lateDefaultPeriods, setLateDefaultPeriods] = useState(1);
  const [priorMissedByStudent, setPriorMissedByStudent] = useState({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeNoteIdx, setActiveNoteIdx] = useState(null);

  useEffect(() => {
    loadAttendanceData();
  }, [currentSchedule]);

  const loadAttendanceData = async () => {
    if (!currentSchedule) return;
    setLoading(true);

    try {
      let studentList = [];
      if (currentSchedule.idLopTc) {
        const res = await getClassStudents(currentSchedule.idLopTc);
        if (res.success && res.data) {
          studentList = res.data;
        }
      }

      const attRes = await getSessionAttendance(
        currentSchedule.id || currentSchedule.scheduleId,
        sessionDate,
        currentSchedule.idLopTc
      );

      const resolvedSessionPeriods =
        attRes?.sessionPeriods || parsePeriodCount(currentSchedule?.periodText, 3);
      const resolvedTotalPeriods =
        attRes?.totalCoursePeriods || (Number(currentSchedule?.credits) || 3) * 15;
      const resolvedLateDefault =
        attRes?.lateDefaultPeriods != null ? Number(attRes.lateDefaultPeriods) : 1;

      setSessionPeriods(resolvedSessionPeriods);
      setTotalCoursePeriods(resolvedTotalPeriods);
      setLateDefaultPeriods(resolvedLateDefault);

      const existingMap = {};
      if (attRes.success && Array.isArray(attRes.data)) {
        for (const record of attRes.data) {
          existingMap[record.studentCode] = record;
        }
      }

      // Tính số tiết đã nghỉ ở CÁC BUỔI KHÁC (trừ buổi hiện tại) để preview % lũy kế theo thời gian thực khi GV bấm
      const priorMap = {};
      const cumMap = attRes?.cumulativeByStudent || {};
      for (const s of studentList) {
        const cum = cumMap[s.studentCode];
        const exist = existingMap[s.studentCode];
        const existMissed = exist
          ? exist.status === 'absent' || exist.status === 'excused'
            ? Number(exist.absentPeriods) || resolvedSessionPeriods
            : exist.status === 'late'
            ? Number(exist.latePeriods) || 0
            : 0
          : 0;
        const priorMissed = Math.max(0, (cum?.totalMissedPeriods || 0) - existMissed);
        priorMap[s.studentCode] = priorMissed;
      }
      setPriorMissedByStudent(priorMap);

      const merged = studentList.map((s) => {
        const exist = existingMap[s.studentCode];
        const st = exist ? exist.status : 'present';
        return {
          studentCode: s.studentCode,
          studentName: s.studentName,
          studentClass: s.studentClass,
          status: st,
          absentPeriods:
            exist && (st === 'absent' || st === 'excused')
              ? Number(exist.absentPeriods) || resolvedSessionPeriods
              : 0,
          latePeriods:
            exist && st === 'late'
              ? Number(exist.latePeriods ?? resolvedLateDefault)
              : 0,
          note: exist ? exist.note || '' : '',
        };
      });

      setStudents(merged);
    } catch (e) {
      console.error('Lỗi tải điểm danh:', e);
    } finally {
      setLoading(false);
    }
  };

  const setStudentStatus = (studentCode, newStatus) => {
    setStudents((prev) =>
      prev.map((s) => {
        if (s.studentCode !== studentCode) return s;
        if (newStatus === 'present') {
          return { ...s, status: 'present', absentPeriods: 0, latePeriods: 0 };
        }
        if (newStatus === 'absent' || newStatus === 'excused') {
          // Mặc định vắng cả buổi (sessionPeriods), cho phép bấm chọn lại 1..N tiết ngay trên dòng
          const nextAbsent =
            (s.status === 'absent' || s.status === 'excused') && s.absentPeriods > 0
              ? s.absentPeriods
              : sessionPeriods;
          return { ...s, status: newStatus, absentPeriods: nextAbsent, latePeriods: 0 };
        }
        // newStatus === 'late'
        return {
          ...s,
          status: 'late',
          absentPeriods: 0,
          latePeriods: s.status === 'late' ? s.latePeriods : lateDefaultPeriods,
        };
      })
    );
  };

  const setStudentAbsentPeriods = (studentCode, periods) => {
    setStudents((prev) =>
      prev.map((s) =>
        s.studentCode === studentCode ? { ...s, absentPeriods: periods } : s
      )
    );
  };

  const setStudentLatePeriods = (studentCode, periods) => {
    setStudents((prev) =>
      prev.map((s) =>
        s.studentCode === studentCode ? { ...s, latePeriods: periods } : s
      )
    );
  };

  const setStudentNote = (studentCode, newNote) => {
    setStudents((prev) =>
      prev.map((s) => (s.studentCode === studentCode ? { ...s, note: newNote } : s))
    );
  };

  const markAllPresent = () => {
    setStudents((prev) =>
      prev.map((s) => ({ ...s, status: 'present', absentPeriods: 0, latePeriods: 0 }))
    );
  };

  const handleToggleLateDefault = (val) => {
    setLateDefaultPeriods(val);
    setStudents((prev) =>
      prev.map((s) => (s.status === 'late' ? { ...s, latePeriods: val } : s))
    );
  };

  const handleExportExcel = async () => {
    const idLopTc = currentSchedule?.idLopTc;
    if (!idLopTc) {
      Alert.alert('Thông báo', 'Lớp học phần chưa có mã lớp tín chỉ (ID_lop_tc) để xuất Excel.');
      return;
    }
    setExporting(true);
    try {
      const { url, headers } = await getClassAttendanceExportConfig(idLopTc);
      const safeName = `DiemDanh_${idLopTc}_${sessionDate}.xlsx`;
      const localUri = `${FileSystem.documentDirectory}${safeName}`;
      const dl = await FileSystem.downloadAsync(url, localUri, { headers });
      if (dl.status === 200) {
        const canShare = await Sharing.isAvailableAsync();
        if (canShare) {
          await Sharing.shareAsync(dl.uri, {
            dialogTitle: `Xuất danh sách điểm danh: ${currentSchedule?.courseName || ''}`,
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          });
        } else {
          Alert.alert('Đã tải thành công', `Đã lưu file Excel: ${safeName}`);
        }
      } else {
        Alert.alert('Lỗi xuất file', `Máy chủ trả về mã ${dl.status}. Vui lòng thử lại.`);
      }
    } catch (err) {
      Alert.alert('Lỗi xuất Excel', err.message || 'Không thể tải danh sách điểm danh!');
    } finally {
      setExporting(false);
    }
  };

  const handleSave = async () => {
    if (!currentSchedule) return;
    setSubmitting(true);

    const payload = {
      scheduleId: currentSchedule.id || currentSchedule.scheduleId,
      idLopTc: currentSchedule.idLopTc || null,
      date: sessionDate,
      classCode: currentSchedule.classCode || '',
      courseName: currentSchedule.courseName || '',
      periodText: currentSchedule.periodText || '',
      sessionPeriods,
      lateDefaultPeriods,
      records: students.map((s) => ({
        studentCode: s.studentCode,
        studentName: s.studentName,
        studentClass: s.studentClass,
        status: s.status,
        absentPeriods: s.absentPeriods,
        latePeriods: s.latePeriods,
        note: s.note,
      })),
    };

    const res = await submitSessionAttendance(payload);
    setSubmitting(false);

    if (res.success) {
      const warnCount = res.warningCount || 0;
      const warnText =
        warnCount > 0 ? `\n⚠️ Có ${warnCount} sinh viên sắp chạm hoặc vượt ngưỡng 20%.` : '';
      const msg =
        res.abnormalCount > 0
          ? `Đã lưu điểm danh! Đã gửi thông báo ${res.abnormalCount} sinh viên vắng/phép/muộn tới GVCN và chính sinh viên.${warnText}`
          : 'Đã lưu điểm danh thành công! Tất cả sinh viên có mặt.';
      Alert.alert('Thành công', msg, [
        {
          text: 'OK',
          onPress: () => {
            if (onClose) onClose();
            else if (navigation?.goBack) navigation.goBack();
          },
        },
      ]);
    } else {
      Alert.alert('Lỗi', res.message || 'Không thể lưu bảng điểm danh!');
    }
  };

  const filteredStudents = students.filter((s) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      (s.studentName && s.studentName.toLowerCase().includes(q)) ||
      (s.studentCode && s.studentCode.toLowerCase().includes(q)) ||
      (s.studentClass && s.studentClass.toLowerCase().includes(q))
    );
  });

  const periodChoices = useMemo(() => {
    const arr = [];
    for (let i = 1; i <= sessionPeriods; i += 1) arr.push(i);
    return arr;
  }, [sessionPeriods]);

  const counts = {
    present: students.filter((s) => s.status === 'present').length,
    absent: students.filter((s) => s.status === 'absent').length,
    excused: students.filter((s) => s.status === 'excused').length,
    late: students.filter((s) => s.status === 'late').length,
  };

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        {/* HEADER */}
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.closeBtn}
            onPress={() => {
              if (onClose) onClose();
              else if (navigation?.goBack) navigation.goBack();
            }}
          >
            <Ionicons name="arrow-back" size={22} color={Colors.textPrimary} />
          </TouchableOpacity>
          <View style={{ flex: 1, marginLeft: 10 }}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {currentSchedule?.courseName || 'Điểm danh buổi học'}
            </Text>
            <Text style={styles.headerSub} numberOfLines={1}>
              {currentSchedule?.classCode || ''} • Ngày {sessionDate} • {sessionPeriods} tiết
            </Text>
          </View>
          {Boolean(currentSchedule?.idLopTc) && (
            <TouchableOpacity
              style={styles.exportBtn}
              onPress={handleExportExcel}
              disabled={exporting}
            >
              {exporting ? (
                <ActivityIndicator size="small" color="#166534" />
              ) : (
                <>
                  <Ionicons name="download-outline" size={15} color="#166534" />
                  <Text style={styles.exportBtnText}>Excel</Text>
                </>
              )}
            </TouchableOpacity>
          )}
        </View>

        {/* SUMMARY STATS BAR */}
        <View style={styles.statsBar}>
          <View style={[styles.statChip, { backgroundColor: '#e8f5e9' }]}>
            <Text style={[styles.statVal, { color: '#2e7d32' }]}>{counts.present}</Text>
            <Text style={[styles.statLbl, { color: '#2e7d32' }]}>Có mặt</Text>
          </View>
          <View style={[styles.statChip, { backgroundColor: '#ffebee' }]}>
            <Text style={[styles.statVal, { color: '#c62828' }]}>{counts.absent}</Text>
            <Text style={[styles.statLbl, { color: '#c62828' }]}>Vắng</Text>
          </View>
          <View style={[styles.statChip, { backgroundColor: '#fffde7' }]}>
            <Text style={[styles.statVal, { color: '#f57f17' }]}>{counts.excused}</Text>
            <Text style={[styles.statLbl, { color: '#f57f17' }]}>Có phép</Text>
          </View>
          <View style={[styles.statChip, { backgroundColor: '#fff3e0' }]}>
            <Text style={[styles.statVal, { color: '#e65100' }]}>{counts.late}</Text>
            <Text style={[styles.statLbl, { color: '#e65100' }]}>Muộn</Text>
          </View>
        </View>

        {/* THANH QUY ƯỚC TIẾT NGHỈ & ĐI MUỘN (20% TRÊN TỔNG TIẾT MÔN) */}
        <View style={styles.ruleBar}>
          <Text style={styles.ruleBarText}>
            Môn {totalCoursePeriods} tiết • Ngưỡng 20% = {Math.floor(totalCoursePeriods * 0.2)} tiết • Đi muộn:
          </Text>
          <View style={styles.lateToggleWrap}>
            {[
              { val: 1, label: 'Tính 1 tiết' },
              { val: 0, label: 'Chỉ nhắc (0t)' },
            ].map((opt) => {
              const active = lateDefaultPeriods === opt.val;
              return (
                <TouchableOpacity
                  key={opt.val}
                  style={[styles.lateToggleBtn, active && styles.lateToggleBtnActive]}
                  onPress={() => handleToggleLateDefault(opt.val)}
                >
                  <Text style={[styles.lateToggleText, active && styles.lateToggleTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* QUICK ACTIONS & SEARCH */}
        <View style={styles.controlRow}>
          <View style={styles.searchBox}>
            <Ionicons name="search" size={16} color={Colors.textMuted} />
            <TextInput
              style={styles.searchInput}
              placeholder="Tìm theo tên hoặc mã SV..."
              placeholderTextColor={Colors.textMuted}
              value={searchQuery}
              onChangeText={setSearchQuery}
            />
            {searchQuery ? (
              <TouchableOpacity onPress={() => setSearchQuery('')}>
                <Ionicons name="close-circle" size={16} color={Colors.textMuted} />
              </TouchableOpacity>
            ) : null}
          </View>

          <TouchableOpacity style={styles.markAllBtn} onPress={markAllPresent}>
            <Ionicons name="checkmark-done-circle" size={16} color="#fff" />
            <Text style={styles.markAllText}>Tất cả có mặt</Text>
          </TouchableOpacity>
        </View>

        {/* STUDENT LIST */}
        {loading ? (
          <View style={styles.centerLoading}>
            <ActivityIndicator size="large" color={Colors.primary} />
            <Text style={styles.loadingText}>Đang tải danh sách sinh viên...</Text>
          </View>
        ) : filteredStudents.length === 0 ? (
          <View style={styles.centerLoading}>
            <Ionicons name="people-outline" size={56} color={Colors.borderLight} />
            <Text style={styles.emptyText}>Không tìm thấy sinh viên nào!</Text>
          </View>
        ) : (
          <FlatList
            data={filteredStudents}
            keyExtractor={(item) => item.studentCode}
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingBottom: (SHOW_SAVE_BUTTON ? 110 : 24) + insets.bottom,
            }}
            renderItem={({ item, index }) => {
              const hasNote = Boolean(item.note);
              const isNoteOpen = activeNoteIdx === item.studentCode;

              // Tính lũy kế % nghỉ theo thời gian thực
              const currentMissed =
                item.status === 'absent' || item.status === 'excused'
                  ? item.absentPeriods || sessionPeriods
                  : item.status === 'late'
                  ? item.latePeriods || 0
                  : 0;
              const liveTotalMissed = (priorMissedByStudent[item.studentCode] || 0) + currentMissed;
              const livePercent =
                totalCoursePeriods > 0
                  ? Math.round((liveTotalMissed / totalCoursePeriods) * 1000) / 10
                  : 0;
              const isCritical = livePercent >= 20;
              const isWarning = !isCritical && livePercent >= 15;

              return (
                <View
                  style={[
                    styles.studentCard,
                    isCritical && styles.studentCardCritical,
                    isWarning && styles.studentCardWarning,
                  ]}
                >
                  <View style={styles.cardMain}>
                    <View style={styles.sttCircle}>
                      <Text style={styles.sttText}>{index + 1}</Text>
                    </View>
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text style={styles.studentName}>{item.studentName}</Text>
                      <Text style={styles.studentSub}>
                        {item.studentCode} {item.studentClass ? `• ${item.studentClass}` : ''}
                      </Text>
                      {liveTotalMissed > 0 && (
                        <View
                          style={[
                            styles.thresholdPill,
                            isCritical
                              ? styles.thresholdPillCritical
                              : isWarning
                              ? styles.thresholdPillWarning
                              : styles.thresholdPillNormal,
                          ]}
                        >
                          <Ionicons
                            name={isCritical ? 'warning' : isWarning ? 'alert-circle' : 'time-outline'}
                            size={11}
                            color={isCritical ? '#b91c1c' : isWarning ? '#b45309' : '#475569'}
                          />
                          <Text
                            style={[
                              styles.thresholdPillText,
                              isCritical && { color: '#b91c1c', fontWeight: '800' },
                              isWarning && { color: '#b45309', fontWeight: '800' },
                            ]}
                          >
                            Nghỉ {liveTotalMissed}/{totalCoursePeriods} tiết ({livePercent}%)
                            {isCritical ? ' • CẤM THI ≥20%' : isWarning ? ' • Sắp chạm 20%' : ''}
                          </Text>
                        </View>
                      )}
                    </View>
                    <TouchableOpacity
                      style={[styles.noteIconBtn, hasNote && styles.noteIconActive]}
                      onPress={() => setActiveNoteIdx(isNoteOpen ? null : item.studentCode)}
                    >
                      <Ionicons
                        name={hasNote ? 'chatbubble' : 'chatbubble-outline'}
                        size={16}
                        color={hasNote ? Colors.primary : Colors.textMuted}
                      />
                    </TouchableOpacity>
                  </View>

                  {/* ATTENDANCE STATUS CHIPS */}
                  <View style={styles.statusChipsRow}>
                    {Object.entries(STATUS_CONFIG).map(([stKey, conf]) => {
                      const isSelected = item.status === stKey;
                      const extraSuffix =
                        isSelected && (stKey === 'absent' || stKey === 'excused')
                          ? ` (${item.absentPeriods || sessionPeriods}t)`
                          : isSelected && stKey === 'late'
                          ? ` (${item.latePeriods || 0}t)`
                          : '';
                      return (
                        <TouchableOpacity
                          key={stKey}
                          style={[
                            styles.statusChipBtn,
                            { borderColor: conf.border },
                            isSelected
                              ? { backgroundColor: conf.bg, borderColor: conf.color }
                              : { backgroundColor: '#fafafa' },
                          ]}
                          onPress={() => setStudentStatus(item.studentCode, stKey)}
                          activeOpacity={0.7}
                        >
                          <Text
                            style={[
                              styles.statusChipText,
                              { color: isSelected ? conf.color : Colors.textMuted },
                            ]}
                          >
                            {conf.label}
                            {extraSuffix}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  {/* CHỌN NHANH SỐ TIẾT VẮNG (CẢ BUỔI / 1 TIẾT / ... N TIẾT) */}
                  {(item.status === 'absent' || item.status === 'excused') && (
                    <View style={styles.periodPickerRow}>
                      <Text style={styles.periodPickerLabel}>Số tiết nghỉ:</Text>
                      <TouchableOpacity
                        style={[
                          styles.periodOptionBtn,
                          (item.absentPeriods || sessionPeriods) === sessionPeriods &&
                            styles.periodOptionBtnActive,
                        ]}
                        onPress={() => setStudentAbsentPeriods(item.studentCode, sessionPeriods)}
                      >
                        <Text
                          style={[
                            styles.periodOptionText,
                            (item.absentPeriods || sessionPeriods) === sessionPeriods &&
                              styles.periodOptionTextActive,
                          ]}
                        >
                          Cả buổi ({sessionPeriods}t)
                        </Text>
                      </TouchableOpacity>
                      {periodChoices
                        .filter((p) => p < sessionPeriods)
                        .map((p) => {
                          const active = item.absentPeriods === p;
                          return (
                            <TouchableOpacity
                              key={p}
                              style={[styles.periodOptionBtn, active && styles.periodOptionBtnActive]}
                              onPress={() => setStudentAbsentPeriods(item.studentCode, p)}
                            >
                              <Text
                                style={[
                                  styles.periodOptionText,
                                  active && styles.periodOptionTextActive,
                                ]}
                              >
                                {p} tiết
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                    </View>
                  )}

                  {/* CHỌN QUY ĐỔI ĐI MUỘN (1 TIẾT / CHỈ NHẮC 0 TIẾT) */}
                  {item.status === 'late' && (
                    <View style={styles.periodPickerRow}>
                      <Text style={styles.periodPickerLabel}>Quy đổi đi muộn:</Text>
                      {[
                        { val: 1, label: 'Tính 1 tiết' },
                        { val: 0, label: 'Chỉ nhắc (0t)' },
                      ].map((opt) => {
                        const active = item.latePeriods === opt.val;
                        return (
                          <TouchableOpacity
                            key={opt.val}
                            style={[
                              styles.periodOptionBtn,
                              active && styles.periodOptionBtnLateActive,
                            ]}
                            onPress={() => setStudentLatePeriods(item.studentCode, opt.val)}
                          >
                            <Text
                              style={[
                                styles.periodOptionText,
                                active && styles.periodOptionTextActive,
                              ]}
                            >
                              {opt.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  )}

                  {/* NOTE INPUT */}
                  {(isNoteOpen || hasNote) && (
                    <View style={styles.noteWrap}>
                      <Ionicons name="pencil-outline" size={14} color={Colors.textMuted} />
                      <TextInput
                        style={styles.noteInput}
                        placeholder="Ghi chú (VD: Muộn 15p, có giấy xin phép)..."
                        placeholderTextColor={Colors.textMuted}
                        value={item.note}
                        onChangeText={(txt) => setStudentNote(item.studentCode, txt)}
                      />
                    </View>
                  )}
                </View>
              );
            }}
          />
        )}

        {/* BOTTOM SAVE BAR */}
        {SHOW_SAVE_BUTTON && (
          <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 12) + 8 }]}>
            <TouchableOpacity
              style={[styles.saveBtn, submitting && { opacity: 0.7 }]}
              onPress={handleSave}
              disabled={submitting}
            >
              {submitting ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <Ionicons name="save-outline" size={20} color="#fff" />
                  <Text style={styles.saveBtnText}>Lưu Điểm Danh ({students.length} SV)</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: Colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: Colors.borderLight,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#f0f2f5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary },
  headerSub: { fontSize: 11.5, color: Colors.textSecondary, marginTop: 2 },
  exportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#dcfce7',
    borderWidth: 1,
    borderColor: '#86efac',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    marginLeft: 8,
  },
  exportBtnText: { fontSize: 12, fontWeight: '800', color: '#166534' },
  statsBar: {
    flexDirection: 'row',
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 8,
    backgroundColor: Colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: Colors.borderLight,
  },
  statChip: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statVal: { fontSize: 16, fontWeight: '800' },
  statLbl: { fontSize: 10, fontWeight: '700', marginTop: 1 },
  ruleBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: '#f8fafc',
    borderBottomWidth: 1,
    borderBottomColor: Colors.borderLight,
  },
  ruleBarText: { fontSize: 11, fontWeight: '600', color: Colors.textSecondary },
  lateToggleWrap: { flexDirection: 'row', gap: 6 },
  lateToggleBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#fff',
  },
  lateToggleBtnActive: {
    backgroundColor: '#e65100',
    borderColor: '#e65100',
  },
  lateToggleText: { fontSize: 10.5, fontWeight: '700', color: '#475569' },
  lateToggleTextActive: { color: '#fff' },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.surface,
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 38,
    borderWidth: 1,
    borderColor: Colors.borderLight,
    gap: 6,
  },
  searchInput: { flex: 1, fontSize: 13, color: Colors.textPrimary },
  markAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#2e7d32',
    paddingHorizontal: 12,
    height: 38,
    borderRadius: 10,
    justifyContent: 'center',
  },
  markAllText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  centerLoading: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 60 },
  loadingText: { marginTop: 10, color: Colors.textSecondary, fontSize: 13 },
  emptyText: { marginTop: 10, color: Colors.textMuted, fontSize: 14 },
  studentCard: {
    backgroundColor: Colors.surface,
    borderRadius: 14,
    padding: 12,
    marginTop: 8,
    borderWidth: 1,
    borderColor: Colors.borderLight,
    elevation: 1,
    shadowColor: Colors.shadowColor,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
  },
  studentCardWarning: { borderColor: '#f59e0b', backgroundColor: '#fffdf7' },
  studentCardCritical: { borderColor: '#dc2626', backgroundColor: '#fff8f8' },
  cardMain: { flexDirection: 'row', alignItems: 'center' },
  sttCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#e8f5e9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sttText: { fontSize: 12, fontWeight: '700', color: '#2e7d32' },
  studentName: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
  studentSub: { fontSize: 11, color: Colors.textSecondary, marginTop: 1 },
  thresholdPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    marginTop: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  thresholdPillNormal: { backgroundColor: '#f1f5f9' },
  thresholdPillWarning: { backgroundColor: '#fef3c7' },
  thresholdPillCritical: { backgroundColor: '#fee2e2' },
  thresholdPillText: { fontSize: 10.5, fontWeight: '600', color: '#475569' },
  noteIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noteIconActive: { backgroundColor: '#e8f5e9' },
  statusChipsRow: { flexDirection: 'row', gap: 6, marginTop: 10 },
  statusChipBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  statusChipText: { fontSize: 11.5, fontWeight: '700' },
  periodPickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 8,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  periodPickerLabel: { fontSize: 11, fontWeight: '700', color: Colors.textSecondary },
  periodOptionBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#fff',
  },
  periodOptionBtnActive: { backgroundColor: '#c62828', borderColor: '#c62828' },
  periodOptionBtnLateActive: { backgroundColor: '#e65100', borderColor: '#e65100' },
  periodOptionText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  periodOptionTextActive: { color: '#fff' },
  noteWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#f9f9f9',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginTop: 8,
    borderWidth: 1,
    borderColor: '#eee',
  },
  noteInput: { flex: 1, fontSize: 12, color: Colors.textPrimary, padding: 2 },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: Colors.surface,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: Colors.borderLight,
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
  },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.primary,
    height: 48,
    borderRadius: 12,
  },
  saveBtnText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
});
