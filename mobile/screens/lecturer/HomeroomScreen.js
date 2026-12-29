import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  getHomeroomAlerts,
  getHomeroomClasses,
  getHomeroomGraduationWarnings,
  getHomeroomOneStopRequests,
  getHomeroomRegistration,
  getHomeroomTuition,
  markHomeroomAlertRead,
  signHomeroomOneStopRequest,
  submitHomeroomOneStopNote,
} from '../../services/api';
import StudentTuitionDetailModal from '../../components/StudentTuitionDetailModal';
import { Colors } from '../../theme/colors';

const ONESTOP_STATUS_META = {
  PENDING_GVCN: { label: '✍️ Chờ GVCN ký', color: '#b45309', bg: '#fef3c7' },
  PENDING_FACULTY: { label: 'Chờ BCN Khoa ký', color: '#6d28d9', bg: '#ede9fe' },
  SUBMITTED: { label: 'Mới tiếp nhận', color: '#0284c7', bg: '#e0f2fe' },
  PROCESSING: { label: 'Đang xử lý', color: '#d97706', bg: '#fef3c7' },
  NEED_MORE_INFO: { label: 'Yêu cầu bổ sung', color: '#e11d48', bg: '#ffe4e6' },
  READY_FOR_PICKUP: { label: 'Chờ nhận KQ', color: '#7c3aed', bg: '#ede9fe' },
  COMPLETED: { label: 'Hoàn thành', color: '#15803d', bg: '#dcfce7' },
  REJECTED: { label: 'Từ chối', color: '#b91c1c', bg: '#fee2e2' },
  CANCELLED: { label: 'Đã hủy', color: '#64748b', bg: '#f1f5f9' },
};

const formatCurrency = (amount) => {
  if (!amount && amount !== 0) return '0 đ';
  return Number(amount).toLocaleString('vi-VN') + ' đ';
};

const getStatusBadgeStyle = (statusId) => {
  switch (statusId) {
    case 0:
      return { label: 'Đang học', color: '#2e7d32', bg: '#e8f5e9', border: '#c8e6c9' };
    case 1:
      return { label: 'Bảo lưu', color: '#e65100', bg: '#fff3e0', border: '#ffe0b2' };
    case 2:
      return { label: 'Thôi học', color: '#c62828', bg: '#ffebee', border: '#ffcdd2' };
    case 3:
      return { label: 'Ngừng học', color: '#616161', bg: '#f5f5f5', border: '#e0e0e0' };
    case 4:
      return { label: 'Tốt nghiệp', color: '#0277bd', bg: '#e1f5fe', border: '#b3e5fc' };
    default:
      return { label: 'Đang học', color: '#2e7d32', bg: '#e8f5e9', border: '#c8e6c9' };
  }
};

export default function HomeroomScreen({ user }) {
  const [classes, setClasses] = useState([]);
  const [selectedClassId, setSelectedClassId] = useState(null);
  const [activeSubTab, setActiveSubTab] = useState('registration'); // 'registration' | 'tuition' | 'alerts'

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Tab 1: Registration data
  const [regData, setRegData] = useState(null);
  const [regLoading, setRegLoading] = useState(false);
  const [selectedStudentDetail, setSelectedStudentDetail] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'active' | 'leave' | 'warning'

  // Tab 2: Tuition data
  const [tuitionData, setTuitionData] = useState(null);
  const [tuitionLoading, setTuitionLoading] = useState(false);
  const [tuitionFilter, setTuitionFilter] = useState('all'); // 'all' | 'debt' | 'settled' | 'surplus'
  const [tuitionStatusFilter, setTuitionStatusFilter] = useState('all'); // 'all' | 'active' | 'leave'
  const [tuitionDetailStudent, setTuitionDetailStudent] = useState(null); // SV đang xem chi tiết học phí

  // Tab 3: Alerts data
  const [alerts, setAlerts] = useState([]);
  const [alertsLoading, setAlertsLoading] = useState(false);

  // Tab 4: One-Stop Service requests of homeroom students
  const [oneStopData, setOneStopData] = useState(null);
  const [oneStopLoading, setOneStopLoading] = useState(false);
  const [selectedOneStopReq, setSelectedOneStopReq] = useState(null);
  const [homeroomNoteText, setHomeroomNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // Tab 5: Early Graduation Warnings (GVCN)
  const [gradData, setGradData] = useState(null);
  const [gradLoading, setGradLoading] = useState(false);
  const [gradFilter, setGradFilter] = useState('all'); // 'all' | 'high_risk' | 'attention' | 'safe'

  const [searchQuery, setSearchQuery] = useState('');

  // 1. Load classes first
  const loadClasses = async () => {
    try {
      const res = await getHomeroomClasses();
      if (res.success && res.data && res.data.length > 0) {
        setClasses(res.data);
        if (!selectedClassId || !res.data.some(c => c.idLop === selectedClassId)) {
          setSelectedClassId(res.data[0].idLop);
        }
      } else {
        setClasses([]);
      }
    } catch (e) {
      console.error(e);
    }
  };

  // 2. Load tab specific data
  const loadTabData = async () => {
    if (activeSubTab === 'registration') {
      if (!selectedClassId) return;
      setRegLoading(true);
      const res = await getHomeroomRegistration(selectedClassId);
      if (res.success) setRegData(res.data);
      setRegLoading(false);
    } else if (activeSubTab === 'tuition') {
      if (!selectedClassId) return;
      setTuitionLoading(true);
      const res = await getHomeroomTuition(selectedClassId);
      if (res.success) setTuitionData(res.data);
      setTuitionLoading(false);
    } else if (activeSubTab === 'alerts') {
      setAlertsLoading(true);
      const res = await getHomeroomAlerts();
      if (res.success) setAlerts(res.data || []);
      setAlertsLoading(false);
    } else if (activeSubTab === 'onestop') {
      if (!selectedClassId) return;
      setOneStopLoading(true);
      const res = await getHomeroomOneStopRequests(selectedClassId);
      if (res.success) setOneStopData(res.data);
      setOneStopLoading(false);
    } else if (activeSubTab === 'grad_warning') {
      if (!selectedClassId) return;
      setGradLoading(true);
      const res = await getHomeroomGraduationWarnings(selectedClassId);
      if (res.success) setGradData(res.data);
      setGradLoading(false);
    }
  };

  const handleGvcnSignRequest = async (reqItem, approved) => {
    if (!selectedClassId || !reqItem) return;
    setSavingNote(true);
    try {
      const res = await signHomeroomOneStopRequest(selectedClassId, reqItem.id, {
        approved,
        note: homeroomNoteText.trim(),
      });
      if (!res.success) {
        Alert.alert('Chưa thể ký duyệt', res.message || 'Vui lòng tạo chữ ký điện tử trong mục Hồ sơ trước!');
        return;
      }
      setSelectedOneStopReq(null);
      await loadTabData();
      Alert.alert('Thành công', res.message);
    } finally {
      setSavingNote(false);
    }
  };

  const handleOpenHomeroomNoteModal = (reqItem) => {
    setSelectedOneStopReq(reqItem);
    setHomeroomNoteText(reqItem.homeroomNote || '');
  };

  const handleSaveHomeroomNote = async () => {
    if (!selectedOneStopReq || !selectedClassId) return;
    if (!homeroomNoteText.trim()) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập ý kiến / xác nhận của GVCN.');
      return;
    }
    setSavingNote(true);
    try {
      const res = await submitHomeroomOneStopNote(
        selectedClassId,
        selectedOneStopReq.id,
        homeroomNoteText.trim()
      );
      if (res.success) {
        Alert.alert('Thành công', 'Đã lưu ý kiến xác nhận của GVCN vào hồ sơ Một cửa.');
        setSelectedOneStopReq(null);
        await loadTabData();
      } else {
        Alert.alert('Không thể lưu', res.message || 'Lỗi lưu ý kiến GVCN.');
      }
    } catch (e) {
      Alert.alert('Lỗi', e.message || 'Không thể lưu ý kiến GVCN.');
    } finally {
      setSavingNote(false);
    }
  };

  useEffect(() => {
    loadClasses().finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (selectedClassId || activeSubTab === 'alerts') {
      loadTabData();
    }
  }, [selectedClassId, activeSubTab]);

  // Đổi lớp → đóng chi tiết học phí của SV lớp cũ
  useEffect(() => {
    setTuitionDetailStudent(null);
  }, [selectedClassId]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadClasses();
    await loadTabData();
    setRefreshing(false);
  }, [selectedClassId, activeSubTab]);

  const handleMarkRead = async (alertId) => {
    await markHomeroomAlertRead(alertId);
    setAlerts(prev => prev.map(a => a.id === alertId ? { ...a, isRead: true } : a));
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.centerWrap}>
          <ActivityIndicator size="large" color={Colors.primary} />
          <Text style={styles.loadingText}>Đang tải thông tin chủ nhiệm...</Text>
        </View>
      </SafeAreaView>
    );
  }

  const selectedClass = classes.find(c => c.idLop === selectedClassId);

  return (
    <SafeAreaView style={styles.container}>
      {/* HEADER */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Chủ Nhiệm</Text>
          <Text style={styles.headerSub} numberOfLines={1}>
            {user?.fullName || 'Giáo viên chủ nhiệm'}
          </Text>
        </View>
        <View style={styles.badgeWrap}>
          <Ionicons name="school" size={15} color="#fff" />
          <Text style={styles.badgeText}>{classes.length} lớp phụ trách</Text>
        </View>
      </View>

      {/* CLASS SELECTOR STRIP — COMPACT CARDS */}
      {classes.length > 0 && activeSubTab !== 'alerts' && (
        <View style={styles.classStripContainer}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.classStripContent}
          >
            {classes.map(c => {
              const isSelected = selectedClassId === c.idLop;
              return (
                <TouchableOpacity
                  key={c.idLop}
                  style={[styles.classChip, isSelected && styles.classChipSelected]}
                  onPress={() => setSelectedClassId(c.idLop)}
                  activeOpacity={0.8}
                >
                  <View style={styles.classCardHeader}>
                    <Text
                      style={[styles.classChipText, isSelected && styles.classChipTextSelected]}
                      numberOfLines={1}
                    >
                      {c.className || c.classCode}
                    </Text>
                    <View
                      style={[
                        styles.cohortBadge,
                        isSelected
                          ? { backgroundColor: 'rgba(255,255,255,0.25)' }
                          : { backgroundColor: Colors.primary + '14' },
                      ]}
                    >
                      <Text style={[styles.cohortText, isSelected && { color: '#fff' }]}>
                        K{c.cohort}
                      </Text>
                    </View>
                  </View>

                  <Text
                    style={[styles.classChipSub, isSelected && { color: '#e8f5e9' }]}
                    numberOfLines={1}
                  >
                    Niên khóa: {c.schoolYearRange || '2024-2028'}
                  </Text>

                  <View style={styles.classStatusRow}>
                    <View
                      style={[
                        styles.statusMiniBadge,
                        isSelected
                          ? { backgroundColor: 'rgba(255,255,255,0.22)' }
                          : { backgroundColor: '#e8f5e9' },
                      ]}
                    >
                      <Text
                        style={[
                          styles.statusMiniText,
                          isSelected ? { color: '#fff' } : { color: '#2e7d32' },
                        ]}
                      >
                        🟢 {c.activeStudents != null ? c.activeStudents : c.studentCount} đang học
                      </Text>
                    </View>
                    {c.leaveStudents > 0 && (
                      <View
                        style={[
                          styles.statusMiniBadge,
                          isSelected
                            ? { backgroundColor: 'rgba(255,255,255,0.18)' }
                            : { backgroundColor: '#ffebee' },
                        ]}
                      >
                        <Text
                          style={[
                            styles.statusMiniText,
                            isSelected ? { color: '#ffd0d0' } : { color: '#c62828' },
                          ]}
                        >
                          🔴 {c.leaveStudents} thôi học
                        </Text>
                      </View>
                    )}
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* SUB-TABS SELECTOR */}
      <View style={styles.tabBarWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabBarScrollContent}
        >
          <TouchableOpacity
            style={[styles.subTabBtn, activeSubTab === 'registration' && styles.subTabActive]}
            onPress={() => setActiveSubTab('registration')}
          >
            <Ionicons
              name={activeSubTab === 'registration' ? 'book' : 'book-outline'}
              size={15}
              color={activeSubTab === 'registration' ? Colors.primary : Colors.textMuted}
            />
            <Text style={[styles.subTabText, activeSubTab === 'registration' && styles.subTabTextActive]}>
              Đăng ký học
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.subTabBtn, activeSubTab === 'tuition' && styles.subTabActive]}
            onPress={() => setActiveSubTab('tuition')}
          >
            <Ionicons
              name={activeSubTab === 'tuition' ? 'wallet' : 'wallet-outline'}
              size={15}
              color={activeSubTab === 'tuition' ? Colors.primary : Colors.textMuted}
            />
            <Text style={[styles.subTabText, activeSubTab === 'tuition' && styles.subTabTextActive]}>
              Học phí
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.subTabBtn, activeSubTab === 'alerts' && styles.subTabActive]}
            onPress={() => setActiveSubTab('alerts')}
          >
            <Ionicons
              name={activeSubTab === 'alerts' ? 'notifications' : 'notifications-outline'}
              size={15}
              color={activeSubTab === 'alerts' ? Colors.primary : Colors.textMuted}
            />
            <Text style={[styles.subTabText, activeSubTab === 'alerts' && styles.subTabTextActive]}>
              Điểm danh
            </Text>
            {alerts.filter(a => !a.isRead).length > 0 && (
              <View style={styles.unreadDot} />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.subTabBtn, activeSubTab === 'onestop' && styles.subTabActive]}
            onPress={() => setActiveSubTab('onestop')}
          >
            <Ionicons
              name={activeSubTab === 'onestop' ? 'document-text' : 'document-text-outline'}
              size={15}
              color={activeSubTab === 'onestop' ? Colors.primary : Colors.textMuted}
            />
            <Text style={[styles.subTabText, activeSubTab === 'onestop' && styles.subTabTextActive]}>
              Một cửa
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.subTabBtn, activeSubTab === 'grad_warning' && styles.subTabActive]}
            onPress={() => setActiveSubTab('grad_warning')}
          >
            <Ionicons
              name={activeSubTab === 'grad_warning' ? 'warning' : 'warning-outline'}
              size={15}
              color={activeSubTab === 'grad_warning' ? '#b91c1c' : Colors.textMuted}
            />
            <Text
              style={[
                styles.subTabText,
                activeSubTab === 'grad_warning' && { color: '#b91c1c' },
              ]}
            >
              Cảnh báo TN
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </View>

      {/* SEARCH BAR */}
      {activeSubTab !== 'alerts' && (
        <View style={styles.searchBar}>
          <Ionicons name="search" size={16} color={Colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Tìm theo tên hoặc mã sinh viên..."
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
      )}

      {/* ========================================================= */}
      {/* SUB-TAB 1: COURSE REGISTRATION */}
      {/* ========================================================= */}
      {activeSubTab === 'registration' && (
        regLoading ? (
          <View style={styles.centerWrap}>
            <ActivityIndicator size="large" color={Colors.primary} />
            <Text style={styles.loadingText}>Đang tổng hợp thông tin đăng ký học...</Text>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={{ paddingBottom: 32 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} />}
          >
            {/* SUMMARY STATS */}
            {regData?.summary && (
              <View style={styles.kpiContainer}>
                <View style={styles.kpiBox}>
                  <Text style={styles.kpiVal}>{regData.summary.totalStudents}</Text>
                  <Text style={styles.kpiLbl}>Sĩ số lớp</Text>
                  <Text style={styles.kpiSubLbl}>
                    {regData.summary.activeCount || 0} đang học
                  </Text>
                </View>
                <View style={styles.kpiBox}>
                  <Text style={[styles.kpiVal, { color: '#2e7d32' }]}>{regData.summary.normalCount}</Text>
                  <Text style={styles.kpiLbl}>Đủ môn KH</Text>
                  <Text style={styles.kpiSubLbl}>Đúng tiến độ</Text>
                </View>
                <View style={styles.kpiBox}>
                  <Text style={[styles.kpiVal, { color: '#c62828' }]}>{regData.summary.warningCount}</Text>
                  <Text style={styles.kpiLbl}>Thiếu môn ⚠️</Text>
                  <Text style={styles.kpiSubLbl}>Cần nhắc nhở</Text>
                </View>
                <View style={styles.kpiBox}>
                  <Text style={[styles.kpiVal, { color: Colors.primary }]}>{regData.summary.avgCredits}</Text>
                  <Text style={styles.kpiLbl}>TB Tín chỉ</Text>
                  <Text style={styles.kpiSubLbl}>Kỳ hiện tại</Text>
                </View>
              </View>
            )}

            {/* STATUS FILTER CHIPS */}
            {regData?.students && regData.students.length > 0 && (
              <View style={styles.statusFilterWrap}>
                <TouchableOpacity
                  style={[styles.filterChip, statusFilter === 'all' && styles.filterChipActive]}
                  onPress={() => setStatusFilter('all')}
                >
                  <Text style={[styles.filterChipText, statusFilter === 'all' && styles.filterChipTextActive]}>
                    Tất cả ({regData.students.length})
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.filterChip, statusFilter === 'active' && styles.filterChipActive]}
                  onPress={() => setStatusFilter('active')}
                >
                  <Text style={[styles.filterChipText, statusFilter === 'active' && styles.filterChipTextActive]}>
                    🟢 Đang học ({regData.summary?.activeCount || regData.students.filter(s => s.statusId === 0).length})
                  </Text>
                </TouchableOpacity>

                {regData.students.some(s => s.statusId === 2) && (
                  <TouchableOpacity
                    style={[styles.filterChip, statusFilter === 'leave' && styles.filterChipActiveRed]}
                    onPress={() => setStatusFilter('leave')}
                  >
                    <Text style={[styles.filterChipText, statusFilter === 'leave' && styles.filterChipTextActive]}>
                      🔴 Thôi học ({regData.summary?.leaveCount || regData.students.filter(s => s.statusId === 2).length})
                    </Text>
                  </TouchableOpacity>
                )}

                {regData.summary?.warningCount > 0 && (
                  <TouchableOpacity
                    style={[styles.filterChip, statusFilter === 'warning' && styles.filterChipActiveWarning]}
                    onPress={() => setStatusFilter('warning')}
                  >
                    <Text style={[styles.filterChipText, statusFilter === 'warning' && styles.filterChipTextActive]}>
                      ⚠️ Thiếu môn ({regData.summary.warningCount})
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {/* PLANNED COURSES INFO BANNER */}
            {regData?.plannedCourses && regData.plannedCourses.length > 0 && (
              <View style={styles.plannedBanner}>
                <Ionicons name="calendar-outline" size={16} color={Colors.primary} />
                <Text style={styles.plannedBannerText}>
                  Kế hoạch mở kỳ này: <Text style={{ fontWeight: '700' }}>{regData.plannedCourses.length} môn học phần</Text>
                </Text>
              </View>
            )}

            {/* STUDENTS REGISTRATION LIST */}
            {regData?.students && regData.students.length > 0 ? (
              regData.students
                .filter(s => {
                  if (statusFilter === 'active') return s.statusId === 0;
                  if (statusFilter === 'leave') return s.statusId === 2;
                  if (statusFilter === 'warning') return s.hasWarning;
                  return true;
                })
                .filter(s => !searchQuery || (s.studentName && s.studentName.toLowerCase().includes(searchQuery.toLowerCase())) || (s.studentCode && s.studentCode.toLowerCase().includes(searchQuery.toLowerCase())))
                .map((stu, idx) => {
                  const statusConf = getStatusBadgeStyle(stu.statusId);
                  const isStudying = stu.statusId === 0;

                  return (
                    <TouchableOpacity
                      key={stu.studentCode || idx}
                      style={[styles.regCard, stu.hasWarning && isStudying && styles.regCardWarning]}
                      onPress={() => setSelectedStudentDetail(stu)}
                      activeOpacity={0.7}
                    >
                      <View style={styles.regCardHeader}>
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text style={styles.stuName}>{stu.studentName}</Text>
                            <View style={[styles.statusBadge, { backgroundColor: statusConf.bg, borderColor: statusConf.border }]}>
                              <Text style={[styles.statusBadgeText, { color: statusConf.color }]}>
                                {statusConf.label}
                              </Text>
                            </View>
                          </View>
                          <Text style={styles.stuCode}>{stu.studentCode}</Text>
                        </View>

                        <View style={styles.creditsBadge}>
                          <Text style={[styles.creditsText, !isStudying && { color: Colors.textMuted }]}>
                            {stu.totalCredits} TC
                          </Text>
                          <Text style={styles.creditsSub}>{stu.registeredCount} môn</Text>
                        </View>
                      </View>

                      {/* Status Info Row */}
                      {isStudying ? (
                        stu.hasWarning ? (
                          <View style={styles.warningRow}>
                            <Ionicons name="warning" size={14} color="#c62828" />
                            <Text style={styles.warningText}>
                              Chưa đăng ký {stu.missingPlannedCourses?.length || 0} môn kế hoạch
                            </Text>
                            <Ionicons name="chevron-forward" size={14} color="#c62828" style={{ marginLeft: 'auto' }} />
                          </View>
                        ) : (
                          <View style={styles.okRow}>
                            <Ionicons name="checkmark-circle" size={14} color="#2e7d32" />
                            <Text style={styles.okText}>Đã đăng ký đầy đủ theo kế hoạch</Text>
                            <Ionicons name="chevron-forward" size={14} color="#2e7d32" style={{ marginLeft: 'auto' }} />
                          </View>
                        )
                      ) : (
                        <View style={styles.leaveRow}>
                          <Ionicons name="information-circle-outline" size={14} color="#b71c1c" />
                          <Text style={styles.leaveText}>Sinh viên đã thôi học / ngừng học tập</Text>
                          <Ionicons name="chevron-forward" size={14} color="#b71c1c" style={{ marginLeft: 'auto' }} />
                        </View>
                      )}

                      {/* Contact Info Row */}
                      {(stu.phone || stu.email) ? (
                        <View style={styles.contactRow}>
                          {stu.phone ? (
                            <View style={styles.contactItem}>
                              <Ionicons name="call-outline" size={12} color={Colors.textMuted} />
                              <Text style={styles.contactText}>{stu.phone}</Text>
                            </View>
                          ) : null}
                          {stu.email ? (
                            <View style={styles.contactItem}>
                              <Ionicons name="mail-outline" size={12} color={Colors.textMuted} />
                              <Text style={styles.contactText} numberOfLines={1}>{stu.email}</Text>
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                    </TouchableOpacity>
                  );
                })
            ) : (
              <View style={styles.emptyWrap}>
                <Ionicons name="book-outline" size={56} color={Colors.borderLight} />
                <Text style={styles.emptyText}>Chưa có dữ liệu đăng ký học kỳ này</Text>
              </View>
            )}
          </ScrollView>
        )
      )}

      {/* ========================================================= */}
      {/* SUB-TAB 2: TUITION */}
      {/* ========================================================= */}
      {activeSubTab === 'tuition' && (
        tuitionLoading ? (
          <View style={styles.centerWrap}>
            <ActivityIndicator size="large" color={Colors.primary} />
            <Text style={styles.loadingText}>Đang tải tình hình công nợ học phí...</Text>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={{ paddingBottom: 32 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} />}
          >
            {/* TUITION OVERVIEW CARD */}
            {tuitionData?.summary && (
              <View style={styles.tuitionOverviewCard}>
                <Text style={styles.tuitionOverviewTitle}>Tổng Hợp Học Phí Lớp</Text>
                {tuitionData.summary.isTermData === false && (
                  <Text style={styles.tuitionNote}>
                    ℹ️ Số liệu công nợ lũy kế chốt gần nhất từ Nhà trường (kỳ 1 năm 2026-2027 chưa chốt sổ)
                  </Text>
                )}
                <View style={styles.tuitionSummaryRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.debtTotalVal}>{formatCurrency(tuitionData.summary.totalDebtAmount)}</Text>
                    <Text style={styles.debtTotalLbl}>Tổng tiền nợ ({tuitionData.summary.debtCount} SV)</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={styles.paidTotalVal}>{formatCurrency(tuitionData.summary.totalPaidAmount)}</Text>
                    <Text style={styles.paidTotalLbl}>Đã nộp</Text>
                  </View>
                </View>

                {/* FILTER SEGMENTS */}
                <View style={styles.filterRow}>
                  {[
                    { id: 'all', label: `Tất cả (${tuitionData.summary.totalStudents})` },
                    { id: 'debt', label: `Còn nợ (${tuitionData.summary.debtCount})` },
                    { id: 'settled', label: `Đã nộp (${tuitionData.summary.settledCount})` },
                    { id: 'surplus', label: `Dư (${tuitionData.summary.surplusCount})` },
                  ].map(f => (
                    <TouchableOpacity
                      key={f.id}
                      style={[styles.filterChip, tuitionFilter === f.id && styles.filterChipActive]}
                      onPress={() => setTuitionFilter(f.id)}
                    >
                      <Text style={[styles.filterChipText, tuitionFilter === f.id && styles.filterChipTextActive]}>
                        {f.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}

            {/* STUDENTS TUITION LIST */}
            {tuitionData?.students && tuitionData.students.length > 0 ? (
              tuitionData.students
                .filter(s => {
                  if (tuitionFilter === 'debt') return s.status === 'debt';
                  if (tuitionFilter === 'settled') return s.status === 'settled';
                  if (tuitionFilter === 'surplus') return s.status === 'surplus';
                  return true;
                })
                .filter(s => !searchQuery || (s.studentName && s.studentName.toLowerCase().includes(searchQuery.toLowerCase())) || (s.studentCode && s.studentCode.toLowerCase().includes(searchQuery.toLowerCase())))
                .map((stu, idx) => {
                  const statusConf = getStatusBadgeStyle(stu.statusId);
                  return (
                    <TouchableOpacity
                      key={stu.studentCode || idx}
                      style={styles.tuitionCard}
                      onPress={() => setTuitionDetailStudent(stu)}
                      activeOpacity={0.7}
                    >
                      <View style={styles.tuitionCardMain}>
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={styles.stuName}>{stu.studentName}</Text>
                            <View style={[styles.statusBadge, { backgroundColor: statusConf.bg, borderColor: statusConf.border }]}>
                              <Text style={[styles.statusBadgeText, { color: statusConf.color }]}>
                                {statusConf.label}
                              </Text>
                            </View>
                          </View>
                          <Text style={styles.stuCode}>{stu.studentCode}</Text>
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          {stu.status === 'debt' && (
                            <View style={styles.debtTag}>
                              <Text style={styles.debtTagText}>Nợ: -{formatCurrency(stu.debtAmount || Math.abs(stu.balance || 0))}</Text>
                            </View>
                          )}
                          {stu.status === 'settled' && (
                            <View style={styles.settledTag}>
                              <Text style={styles.settledTagText}>Đã hoàn thành</Text>
                            </View>
                          )}
                          {stu.status === 'surplus' && (
                            <View style={styles.surplusTag}>
                              <Text style={styles.surplusTagText}>Dư: +{formatCurrency(stu.surplusAmount || Math.abs(stu.balance || 0))}</Text>
                            </View>
                          )}
                        </View>
                      </View>

                      <View style={styles.tuitionDetailRow}>
                        <Text style={styles.tuitionDetailText}>Phải nộp: {formatCurrency(stu.mustPay)}</Text>
                        <Text style={styles.tuitionDetailText}>Đã nộp: {formatCurrency(stu.paid)}</Text>
                        {stu.exemption > 0 ? (
                          <Text style={[styles.tuitionDetailText, { color: '#0288d1' }]}>
                            Miễn giảm: {formatCurrency(stu.exemption)}
                          </Text>
                        ) : null}
                        <Ionicons name="chevron-forward" size={14} color={Colors.textMuted} />
                      </View>

                      {(stu.phone || stu.email) ? (
                        <View style={styles.contactRow}>
                          {stu.phone ? (
                            <View style={styles.contactItem}>
                              <Ionicons name="call-outline" size={12} color={stu.status === 'debt' ? '#c62828' : Colors.textMuted} />
                              <Text style={[styles.contactText, stu.status === 'debt' && { color: '#c62828', fontWeight: '700' }]}>{stu.phone}</Text>
                            </View>
                          ) : null}
                          {stu.email ? (
                            <View style={styles.contactItem}>
                              <Ionicons name="mail-outline" size={12} color={Colors.textMuted} />
                              <Text style={styles.contactText} numberOfLines={1}>{stu.email}</Text>
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                    </TouchableOpacity>
                  );
                })
            ) : (
              <View style={styles.emptyWrap}>
                <Ionicons name="wallet-outline" size={56} color={Colors.borderLight} />
                <Text style={styles.emptyText}>Không tìm thấy sinh viên nào!</Text>
              </View>
            )}
          </ScrollView>
        )
      )}

      {/* ========================================================= */}
      {/* SUB-TAB 3: ATTENDANCE ALERTS FROM COURSE LECTURERS */}
      {/* ========================================================= */}
      {activeSubTab === 'alerts' && (
        alertsLoading ? (
          <View style={styles.centerWrap}>
            <ActivityIndicator size="large" color={Colors.primary} />
            <Text style={styles.loadingText}>Đang tải nhật ký điểm danh...</Text>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={{ paddingBottom: 32 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} />}
          >
            {alerts.length > 0 ? (
              alerts.map(alert => {
                const rawList = alert.abnormalStudents || alert.studentDetails;
                let abnormalList = [];
                try {
                  abnormalList = typeof rawList === 'string'
                    ? JSON.parse(rawList)
                    : (rawList || []);
                } catch (e) {
                  abnormalList = [];
                }

                const teacherName = alert.lecturerName || alert.courseTeacherName || 'Chưa rõ';
                const className = alert.className || alert.homeroomClass || '';
                const sessionDate = alert.sessionDate || '';
                const periodText = alert.periodText ? `Tiết ${alert.periodText}` : '';
                const roomText = alert.room ? `Phòng ${alert.room}` : '';
                const metaText = [sessionDate, className, periodText, roomText].filter(Boolean).join(' • ');

                return (
                  <View key={alert.id} style={[styles.alertCard, !alert.isRead && styles.alertCardUnread]}>
                    <View style={styles.alertHeader}>
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={styles.alertCourseName}>{alert.courseName}</Text>
                        <Text style={styles.alertMeta}>{metaText}</Text>
                      </View>
                      <View style={styles.alertCounts}>
                        {alert.absentCount > 0 && (
                          <View style={[styles.countPill, { backgroundColor: '#ffebee' }]}>
                            <Text style={[styles.countPillText, { color: '#c62828' }]}>{alert.absentCount} vắng</Text>
                          </View>
                        )}
                        {alert.lateCount > 0 && (
                          <View style={[styles.countPill, { backgroundColor: '#fff3e0' }]}>
                            <Text style={[styles.countPillText, { color: '#e65100' }]}>{alert.lateCount} muộn</Text>
                          </View>
                        )}
                        {alert.excusedCount > 0 && (
                          <View style={[styles.countPill, { backgroundColor: '#e8f5e9' }]}>
                            <Text style={[styles.countPillText, { color: '#2e7d32' }]}>{alert.excusedCount} phép</Text>
                          </View>
                        )}
                      </View>
                    </View>

                    <Text style={styles.alertTeacher}>
                      Giảng viên bộ môn: <Text style={{ fontWeight: '700', color: Colors.textPrimary }}>{teacherName}</Text>
                    </Text>

                    {abnormalList.length > 0 && (
                      <View style={styles.alertStudentList}>
                        <Text style={styles.alertStudentListTitle}>Danh sách sinh viên vi phạm:</Text>
                        {abnormalList.map((st, sIdx) => {
                          const isAbsent = st.status === 'absent';
                          const isLate = st.status === 'late';
                          return (
                            <View
                              key={sIdx}
                              style={[
                                styles.abnormalRow,
                                isAbsent && styles.abnormalRowAbsent,
                                isLate && styles.abnormalRowLate,
                              ]}
                            >
                              <View style={styles.abnormalStudentMain}>
                                <View
                                  style={[
                                    styles.abnormalStatusDot,
                                    { backgroundColor: isAbsent ? '#ef4444' : isLate ? '#f59e0b' : '#10b981' },
                                  ]}
                                />
                                <View style={{ flex: 1 }}>
                                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <Text style={styles.abnormalName}>{st.studentName}</Text>
                                    <Text style={styles.abnormalCode}>({st.studentCode})</Text>
                                  </View>
                                  {st.note ? <Text style={styles.abnormalNote}>{st.note}</Text> : null}
                                </View>
                              </View>

                              <View
                                style={[
                                  styles.abnormalStatusBadge,
                                  isAbsent && styles.badgeStatusAbsent,
                                  isLate && styles.badgeStatusLate,
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.abnormalStatusText,
                                    isAbsent && styles.textStatusAbsent,
                                    isLate && styles.textStatusLate,
                                  ]}
                                >
                                  {isAbsent ? 'Vắng mặt' : isLate ? `Muộn ${st.lateMinutes || 15}p` : 'Phép'}
                                </Text>
                              </View>
                            </View>
                          );
                        })}
                      </View>
                    )}

                    {!alert.isRead && (
                      <TouchableOpacity
                        style={styles.markReadBtn}
                        onPress={() => handleMarkRead(alert.id)}
                      >
                        <Ionicons name="checkmark-done" size={14} color={Colors.primary} />
                        <Text style={styles.markReadText}>Đánh dấu đã đọc</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                );
              })
            ) : (
              <View style={styles.emptyWrap}>
                <Ionicons name="notifications-outline" size={56} color={Colors.borderLight} />
                <Text style={styles.emptyText}>Chưa có thông báo điểm danh nào!</Text>
                <Text style={styles.emptySub}>
                  Khi giảng viên bộ môn điểm danh có sinh viên lớp vắng hoặc đi muộn, thông báo sẽ hiển thị tại đây.
                </Text>
              </View>
            )}
          </ScrollView>
        )
      )}

      {/* ========================================================= */}
      {/* SUB-TAB 4: ONE-STOP SERVICE REQUESTS (GVCN THEO DÕI & GHI Ý KIẾN) */}
      {/* ========================================================= */}
      {activeSubTab === 'onestop' && (
        oneStopLoading ? (
          <View style={styles.centerWrap}>
            <ActivityIndicator size="large" color={Colors.primary} />
            <Text style={styles.loadingText}>Đang tải hồ sơ Một cửa của lớp chủ nhiệm...</Text>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={{ paddingBottom: 32 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} />}
          >
            {oneStopData?.summary && (
              <View style={styles.kpiContainer}>
                <View style={styles.kpiBox}>
                  <Text style={styles.kpiVal}>{oneStopData.summary.totalRequests || 0}</Text>
                  <Text style={styles.kpiLbl}>Tổng hồ sơ</Text>
                  <Text style={styles.kpiSubLbl}>Lớp chủ nhiệm</Text>
                </View>
                <View style={styles.kpiBox}>
                  <Text style={[styles.kpiVal, { color: '#d97706' }]}>{oneStopData.summary.pendingCount || 0}</Text>
                  <Text style={styles.kpiLbl}>Đang xử lý</Text>
                  <Text style={styles.kpiSubLbl}>Chờ kết quả</Text>
                </View>
                <View style={styles.kpiBox}>
                  <Text style={[styles.kpiVal, { color: '#15803d' }]}>{oneStopData.summary.completedCount || 0}</Text>
                  <Text style={styles.kpiLbl}>Hoàn thành</Text>
                  <Text style={styles.kpiSubLbl}>Đã trả KQ</Text>
                </View>
                <View style={styles.kpiBox}>
                  <Text style={[styles.kpiVal, { color: '#b91c1c' }]}>{oneStopData.summary.rejectedCount || 0}</Text>
                  <Text style={styles.kpiLbl}>Từ chối</Text>
                  <Text style={styles.kpiSubLbl}>Không duyệt</Text>
                </View>
              </View>
            )}

            {(oneStopData?.requests || [])
              .filter(r => !searchQuery || (r.studentName && r.studentName.toLowerCase().includes(searchQuery.toLowerCase())) || (r.studentCode && r.studentCode.toLowerCase().includes(searchQuery.toLowerCase())) || (r.requestCode && r.requestCode.toLowerCase().includes(searchQuery.toLowerCase())))
              .map(reqItem => {
                const stMeta = ONESTOP_STATUS_META[reqItem.status] || ONESTOP_STATUS_META.SUBMITTED;
                return (
                  <View key={reqItem.id} style={styles.regCard}>
                    <View style={styles.regCardHeader}>
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: Colors.primary }}>
                          #{reqItem.requestCode} • {reqItem.service?.department || 'Phòng chức năng'}
                        </Text>
                        <Text style={[styles.stuName, { marginTop: 2 }]}>
                          {reqItem.service?.name || 'Thủ tục hành chính'}
                        </Text>
                        <Text style={styles.stuCode}>
                          SV: {reqItem.studentName} ({reqItem.studentCode})
                        </Text>
                      </View>
                      <View style={[styles.statusBadge, { backgroundColor: stMeta.bg, borderColor: stMeta.color + '40', paddingHorizontal: 8, paddingVertical: 4 }]}>
                        <Text style={[styles.statusBadgeText, { color: stMeta.color, fontSize: 11 }]}>
                          {stMeta.label}
                        </Text>
                      </View>
                    </View>

                    {reqItem.studentNote ? (
                      <View style={{ marginTop: 8, backgroundColor: '#f8fafc', padding: 8, borderRadius: 8 }}>
                        <Text style={{ fontSize: 11, color: Colors.textSecondary }}>
                          💬 Lý do / Ghi chú SV: <Text style={{ color: Colors.textPrimary, fontWeight: '600' }}>{reqItem.studentNote}</Text>
                        </Text>
                      </View>
                    ) : null}

                    {reqItem.homeroomNote ? (
                      <View style={{ marginTop: 8, backgroundColor: '#f5f3ff', padding: 8, borderRadius: 8, borderWidth: 1, borderColor: '#ddd6fe' }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#5b21b6' }}>
                          🏫 Ý kiến xác nhận của GVCN ({reqItem.homeroomNotedBy || 'GVCN'}):
                        </Text>
                        <Text style={{ fontSize: 12, color: '#4c1d95', marginTop: 2 }}>
                          {reqItem.homeroomNote}
                        </Text>
                      </View>
                    ) : null}

                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#f1f5f9' }}>
                      <Text style={{ fontSize: 11, color: Colors.textMuted }}>
                        Ngày nộp: {reqItem.createdAt ? new Date(reqItem.createdAt).toLocaleDateString('vi-VN') : ''}
                      </Text>
                      <TouchableOpacity
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          backgroundColor: reqItem.status === 'pending_gvcn' ? '#d97706' : Colors.primary + '15',
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 8,
                        }}
                        onPress={() => handleOpenHomeroomNoteModal(reqItem)}
                      >
                        <Ionicons
                          name="create-outline"
                          size={14}
                          color={reqItem.status === 'pending_gvcn' ? '#fff' : Colors.primary}
                        />
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: '700',
                            color: reqItem.status === 'pending_gvcn' ? '#fff' : Colors.primary,
                          }}
                        >
                          {reqItem.status === 'pending_gvcn'
                            ? '✍️ Ký duyệt GVCN'
                            : reqItem.homeroomNote
                            ? 'Sửa ý kiến GVCN'
                            : 'Ghi ý kiến GVCN'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}

            {(!oneStopData?.requests || oneStopData.requests.length === 0) && (
              <View style={styles.emptyWrap}>
                <Ionicons name="document-text-outline" size={56} color={Colors.borderLight} />
                <Text style={styles.emptyText}>Chưa có hồ sơ Một cửa nào của lớp này</Text>
                <Text style={styles.emptySub}>
                  Khi sinh viên trong lớp chủ nhiệm gửi yêu cầu Dịch vụ Một cửa (Xin giấy xác nhận, bảo lưu, học bổng...), danh sách sẽ hiển thị tại đây để GVCN theo dõi và ghi ý kiến xác nhận.
                </Text>
              </View>
            )}
          </ScrollView>
        )
      )}

      {/* ========================================================= */}
      {/* SUB-TAB 5: CẢNH BÁO SỚM TỐT NGHIỆP (GVCN) */}
      {/* ========================================================= */}
      {activeSubTab === 'grad_warning' && (
        gradLoading ? (
          <View style={styles.centerWrap}>
            <ActivityIndicator size="large" color={Colors.primary} />
            <Text style={styles.loadingText}>Đang rà soát tiến độ tốt nghiệp của lớp...</Text>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={{ paddingBottom: 32 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} />}
          >
            {gradData?.summary && (
              <View style={styles.kpiContainer}>
                <View style={styles.kpiBox}>
                  <Text style={styles.kpiVal}>{gradData.summary.total || 0}</Text>
                  <Text style={styles.kpiLbl}>Đang học</Text>
                  <Text style={styles.kpiSubLbl}>{gradData.degreeLabel || 'CTĐT'}</Text>
                </View>
                <View style={styles.kpiBox}>
                  <Text style={[styles.kpiVal, { color: '#b91c1c' }]}>{gradData.summary.highRisk || 0}</Text>
                  <Text style={styles.kpiLbl}>Nguy cơ cao</Text>
                  <Text style={styles.kpiSubLbl}>Cần xử lý gấp</Text>
                </View>
                <View style={styles.kpiBox}>
                  <Text style={[styles.kpiVal, { color: '#d97706' }]}>{gradData.summary.attention || 0}</Text>
                  <Text style={styles.kpiLbl}>Cần lưu ý</Text>
                  <Text style={styles.kpiSubLbl}>Nợ môn / CĐR</Text>
                </View>
                <View style={styles.kpiBox}>
                  <Text style={[styles.kpiVal, { color: '#15803d' }]}>{gradData.summary.safe || 0}</Text>
                  <Text style={styles.kpiLbl}>An toàn</Text>
                  <Text style={styles.kpiSubLbl}>Đúng tiến độ</Text>
                </View>
              </View>
            )}

            {gradData?.students && gradData.students.length > 0 && (
              <View style={styles.statusFilterWrap}>
                <TouchableOpacity
                  style={[styles.filterChip, gradFilter === 'all' && styles.filterChipActive]}
                  onPress={() => setGradFilter('all')}
                >
                  <Text style={[styles.filterChipText, gradFilter === 'all' && styles.filterChipTextActive]}>
                    Tất cả ({gradData.students.length})
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.filterChip, gradFilter === 'high_risk' && styles.filterChipActiveRed]}
                  onPress={() => setGradFilter('high_risk')}
                >
                  <Text style={[styles.filterChipText, gradFilter === 'high_risk' && styles.filterChipTextActive]}>
                    🔴 Nguy cơ cao ({gradData.summary?.highRisk || 0})
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.filterChip, gradFilter === 'attention' && styles.filterChipActiveWarning]}
                  onPress={() => setGradFilter('attention')}
                >
                  <Text style={[styles.filterChipText, gradFilter === 'attention' && styles.filterChipTextActive]}>
                    🟠 Cần lưu ý ({gradData.summary?.attention || 0})
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.filterChip, gradFilter === 'safe' && styles.filterChipActive]}
                  onPress={() => setGradFilter('safe')}
                >
                  <Text style={[styles.filterChipText, gradFilter === 'safe' && styles.filterChipTextActive]}>
                    🟢 An toàn ({gradData.summary?.safe || 0})
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {(gradData?.students || [])
              .filter(s => gradFilter === 'all' || s.riskLevel === gradFilter)
              .filter(
                s =>
                  !searchQuery ||
                  (s.studentName && s.studentName.toLowerCase().includes(searchQuery.toLowerCase())) ||
                  (s.studentCode && s.studentCode.toLowerCase().includes(searchQuery.toLowerCase()))
              )
              .map((stu, idx) => {
                const isHigh = stu.riskLevel === 'high_risk';
                const isAtt = stu.riskLevel === 'attention';
                const riskColor = isHigh ? '#b91c1c' : isAtt ? '#b45309' : '#15803d';
                const riskBg = isHigh ? '#fee2e2' : isAtt ? '#fef3c7' : '#dcfce7';
                const riskLabel = isHigh ? '🔴 Nguy cơ cao' : isAtt ? '🟠 Cần lưu ý' : '🟢 An toàn';

                return (
                  <View
                    key={stu.studentCode || idx}
                    style={[
                      styles.regCard,
                      isHigh && { borderColor: '#fca5a5', backgroundColor: '#fffbfa' },
                      isAtt && { borderColor: '#fcd34d', backgroundColor: '#fffdf7' },
                    ]}
                  >
                    <View style={styles.regCardHeader}>
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={styles.stuName}>{stu.studentName}</Text>
                        <Text style={styles.stuCode}>
                          {stu.studentCode} • {stu.degreeLabel || 'ĐH'}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.statusBadge,
                          { backgroundColor: riskBg, borderColor: riskColor + '40', paddingHorizontal: 8, paddingVertical: 4 },
                        ]}
                      >
                        <Text style={[styles.statusBadgeText, { color: riskColor }]}>{riskLabel}</Text>
                      </View>
                    </View>

                    <View
                      style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        gap: 10,
                        marginTop: 8,
                        paddingTop: 8,
                        borderTopWidth: 1,
                        borderTopColor: '#f1f5f9',
                      }}
                    >
                      <Text style={{ fontSize: 12, color: Colors.textPrimary, fontWeight: '700' }}>
                        TC: {stu.passedCredits}/{stu.totalCreditsRequired} ({stu.progressPercent}%)
                      </Text>
                      <Text style={{ fontSize: 12, color: stu.cpa != null && stu.cpa < 2.0 ? '#b91c1c' : Colors.textPrimary, fontWeight: '700' }}>
                        CPA: {stu.cpa != null ? stu.cpa : '—'}
                      </Text>
                      <Text style={{ fontSize: 12, color: stu.failedCoursesCount > 0 ? '#b91c1c' : '#15803d', fontWeight: '700' }}>
                        Môn F: {stu.failedCoursesCount || 0}
                      </Text>
                    </View>

                    {stu.missingStandards && stu.missingStandards.length > 0 && (
                      <Text style={{ fontSize: 11, color: '#92400e', marginTop: 6 }}>
                        Thiếu CĐR: {stu.missingStandards.join(', ')}
                      </Text>
                    )}

                    {stu.recommendations && stu.recommendations.length > 0 && (
                      <View style={{ marginTop: 6, backgroundColor: '#f8fafc', padding: 8, borderRadius: 8 }}>
                        {stu.recommendations.slice(0, 2).map((rec, rIdx) => (
                          <Text key={rIdx} style={{ fontSize: 11, color: Colors.textSecondary, lineHeight: 16 }}>
                            • {rec}
                          </Text>
                        ))}
                      </View>
                    )}
                  </View>
                );
              })}

            {(!gradData?.students || gradData.students.length === 0) && (
              <View style={styles.emptyWrap}>
                <Ionicons name="school-outline" size={56} color={Colors.borderLight} />
                <Text style={styles.emptyText}>Chưa có dữ liệu rà soát tốt nghiệp</Text>
                <Text style={styles.emptySub}>
                  Hệ thống tự động đối soát tín chỉ tích lũy, điểm F, CPA và 4 chuẩn đầu ra cho từng sinh viên đang học trong lớp chủ nhiệm.
                </Text>
              </View>
            )}
          </ScrollView>
        )
      )}

      {/* MODAL: GHI Ý KIẾN XÁC NHẬN CỦA GVCN CHO HỒ SƠ MỘT CỬA */}
      <Modal
        visible={Boolean(selectedOneStopReq)}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedOneStopReq(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={styles.modalTitle}>Ý kiến Xác nhận của GVCN</Text>
                <Text style={styles.modalSub}>
                  #{selectedOneStopReq?.requestCode} • {selectedOneStopReq?.studentName} ({selectedOneStopReq?.studentCode})
                </Text>
              </View>
              <TouchableOpacity
                style={styles.modalCloseBtn}
                onPress={() => setSelectedOneStopReq(null)}
              >
                <Ionicons name="close" size={20} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>

            <Text style={{ fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4 }}>
              Thủ tục: {selectedOneStopReq?.service?.name || selectedOneStopReq?.serviceName}
            </Text>
            {(selectedOneStopReq?.studentPhone || selectedOneStopReq?.studentEmail) ? (
              <Text style={{ fontSize: 12, color: Colors.textSecondary, marginBottom: 6 }}>
                📞 {selectedOneStopReq?.studentPhone || '—'} • ✉️ {selectedOneStopReq?.studentEmail || '—'}
              </Text>
            ) : null}
            {Array.isArray(selectedOneStopReq?.formData?.selectedExams) &&
              selectedOneStopReq.formData.selectedExams.length > 0 && (
                <View style={{ marginBottom: 10, padding: 10, backgroundColor: '#f8fafc', borderRadius: 10, borderWidth: 1, borderColor: '#cbd5e1' }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#0f172a', marginBottom: 4 }}>
                    📚 Danh sách môn trong đơn ({selectedOneStopReq.formData.selectedExams.length} môn):
                  </Text>
                  {selectedOneStopReq.formData.selectedExams.map((ex, i) => (
                    <Text key={i} style={{ fontSize: 12, color: '#334155', marginBottom: 3 }}>
                      {i + 1}. <Text style={{ fontWeight: '700' }}>{ex.courseName}</Text>
                      {ex.courseCode ? ` (${ex.courseCode})` : ''}
                      {ex.examBatchName ? ` — ${ex.examBatchName}` : ''}
                      {ex.examDate ? ` • ${ex.examDate}` : ''}
                      {ex.examPeriod ? ` (${ex.examPeriod})` : ''}
                    </Text>
                  ))}
                  {selectedOneStopReq?.formData?.reason ? (
                    <Text style={{ fontSize: 12, color: '#9a3412', marginTop: 2 }}>
                      Lý do: {selectedOneStopReq.formData.reason}
                    </Text>
                  ) : null}
                </View>
              )}
            <Text style={{ fontSize: 12, color: Colors.textSecondary, marginBottom: 10 }}>
              Ý kiến xác nhận của GVCN sẽ được đính kèm trực tiếp vào hồ sơ để BCN Khoa &amp; Phòng Đào tạo căn cứ giải quyết.
            </Text>

            <TextInput
              style={{
                borderWidth: 1,
                borderColor: Colors.borderLight,
                borderRadius: 10,
                padding: 12,
                minHeight: 90,
                textAlignVertical: 'top',
                fontSize: 13,
                color: Colors.textPrimary,
                backgroundColor: '#f8fafc',
              }}
              multiline
              placeholder="Nhập nhận xét / xác nhận của GVCN về tình hình học tập, hoàn cảnh của sinh viên..."
              placeholderTextColor={Colors.textMuted}
              value={homeroomNoteText}
              onChangeText={setHomeroomNoteText}
            />

            {selectedOneStopReq?.status === 'pending_gvcn' && (
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                <TouchableOpacity
                  style={{
                    flex: 1,
                    backgroundColor: '#dc2626',
                    paddingVertical: 12,
                    borderRadius: 10,
                    alignItems: 'center',
                    opacity: savingNote ? 0.6 : 1,
                  }}
                  disabled={savingNote}
                  onPress={() => handleGvcnSignRequest(selectedOneStopReq, false)}
                >
                  <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>❌ Từ chối</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={{
                    flex: 1.5,
                    backgroundColor: '#166534',
                    paddingVertical: 12,
                    borderRadius: 10,
                    alignItems: 'center',
                    opacity: savingNote ? 0.6 : 1,
                  }}
                  disabled={savingNote}
                  onPress={() => handleGvcnSignRequest(selectedOneStopReq, true)}
                >
                  <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>
                    ✍️ Ký Xác Nhận &amp; Chuyển Tiếp
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            <TouchableOpacity
              style={{
                marginTop: 14,
                backgroundColor: Colors.primary,
                paddingVertical: 12,
                borderRadius: 10,
                alignItems: 'center',
                opacity: savingNote ? 0.6 : 1,
              }}
              disabled={savingNote}
              onPress={handleSaveHomeroomNote}
            >
              <Text style={{ color: '#fff', fontWeight: '800', fontSize: 14 }}>
                {savingNote ? 'Đang lưu...' : 'Lưu ý kiến xác nhận GVCN'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* MODAL: CHI TIẾT ĐĂNG KÝ HỌC CỦA SINH VIÊN */}
      <Modal
        visible={Boolean(selectedStudentDetail)}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedStudentDetail(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={styles.modalTitle}>{selectedStudentDetail?.studentName}</Text>
                <Text style={styles.modalSub}>
                  MSSV: {selectedStudentDetail?.studentCode} • Lớp: {selectedStudentDetail?.studentClass}
                </Text>
                {selectedStudentDetail?.phone ? (
                  <Text style={styles.modalContact}>
                    📞 {selectedStudentDetail.phone} • ✉️ {selectedStudentDetail.email || 'Chưa cập nhật'}
                  </Text>
                ) : null}
              </View>
              <TouchableOpacity
                style={styles.modalCloseBtn}
                onPress={() => setSelectedStudentDetail(null)}
              >
                <Ionicons name="close" size={20} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 420 }}>
              {/* STATUS BADGE */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                <Text style={{ fontSize: 13, color: Colors.textSecondary }}>Trạng thái:</Text>
                {(() => {
                  const conf = getStatusBadgeStyle(selectedStudentDetail?.statusId);
                  return (
                    <View style={[styles.statusBadge, { backgroundColor: conf.bg, borderColor: conf.border }]}>
                      <Text style={[styles.statusBadgeText, { color: conf.color, fontWeight: '700' }]}>
                        {conf.label}
                      </Text>
                    </View>
                  );
                })()}
              </View>

              {/* MISSING PLANNED COURSES */}
              {selectedStudentDetail?.missingPlannedCourses?.length > 0 && selectedStudentDetail?.statusId === 0 && (
                <View style={styles.modalSection}>
                  <Text style={[styles.modalSectionTitle, { color: '#c62828' }]}>
                    ⚠️ Môn học phần kế hoạch chưa đăng ký ({selectedStudentDetail.missingPlannedCourses.length}):
                  </Text>
                  {selectedStudentDetail.missingPlannedCourses.map((mc, mIdx) => (
                    <View key={mIdx} style={styles.missingCourseItem}>
                      <Ionicons name="alert-circle" size={16} color="#c62828" />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.missingCourseName}>{mc.courseName}</Text>
                        <Text style={styles.missingCourseCode}>{mc.courseCode} • {mc.credits} TC</Text>
                      </View>
                    </View>
                  ))}
                </View>
              )}

              {/* REGISTERED COURSES */}
              <View style={styles.modalSection}>
                <Text style={styles.modalSectionTitle}>
                  📚 Danh sách môn đã đăng ký ({selectedStudentDetail?.registeredCourses?.length || 0}):
                </Text>
                {selectedStudentDetail?.registeredCourses?.map((rc, rIdx) => (
                  <View key={rIdx} style={styles.regCourseItem}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.regCourseName}>{rc.courseName}</Text>
                      <Text style={styles.regCourseCode}>{rc.courseCode} • {rc.credits} TC • {rc.classSection || ''}</Text>
                    </View>
                    <View style={[styles.retakeTag, rc.isRetake ? { backgroundColor: '#fff3e0' } : { backgroundColor: '#e8f5e9' }]}>
                      <Text style={[styles.retakeTagText, rc.isRetake ? { color: '#e65100' } : { color: '#2e7d32' }]}>
                        {rc.tag}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* MÀN HÌNH: CHI TIẾT HỌC PHÍ TỪNG KỲ CỦA SINH VIÊN (GVCN) */}
      <StudentTuitionDetailModal
        idLop={selectedClassId}
        student={tuitionDetailStudent}
        onClose={() => setTuitionDetailStudent(null)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12,
    backgroundColor: Colors.surface, borderBottomWidth: 1, borderBottomColor: Colors.borderLight,
  },
  headerTitle: { fontSize: 24, fontWeight: '800', color: Colors.textPrimary },
  headerSub: { fontSize: 13, color: Colors.textSecondary, marginTop: 2 },
  badgeWrap: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: Colors.primary, paddingHorizontal: 12, paddingVertical: 6,
    borderRadius: 20,
  },
  badgeText: { fontSize: 12, fontWeight: '700', color: '#fff' },

  // CLASS STRIP — COMPACT CARD STYLING
  classStripContainer: {
    backgroundColor: Colors.surface,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: Colors.borderLight,
  },
  classStripContent: {
    paddingHorizontal: 16,
    gap: 10,
    alignItems: 'center',
  },
  classChip: {
    width: 170,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: '#f8fafc',
    borderWidth: 1.5,
    borderColor: '#e2e8f0',
  },
  classChipSelected: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
    elevation: 3,
    shadowColor: Colors.primary,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  classCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  classChipText: {
    fontSize: 14,
    fontWeight: '800',
    color: Colors.textPrimary,
    flex: 1,
  },
  classChipTextSelected: {
    color: '#ffffff',
  },
  cohortBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    marginLeft: 6,
  },
  cohortText: {
    fontSize: 10,
    fontWeight: '800',
    color: Colors.primary,
  },
  classChipSub: {
    fontSize: 11,
    color: Colors.textSecondary,
    marginTop: 3,
  },
  classStatusRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 6,
  },
  statusMiniBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  statusMiniText: {
    fontSize: 10,
    fontWeight: '700',
  },

  // SUB-TABS SELECTOR
  tabBarWrap: {
    backgroundColor: Colors.surface,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: Colors.borderLight,
  },
  tabBarScrollContent: {
    paddingHorizontal: 14,
    gap: 8,
    alignItems: 'center',
  },
  subTabBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: '#f5f5f5',
  },
  subTabActive: { backgroundColor: Colors.primary + '15' },
  subTabText: { fontSize: 12, fontWeight: '700', color: Colors.textMuted },
  subTabTextActive: { color: Colors.primary },
  unreadDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#c62828', position: 'absolute', top: 6, right: 8 },

  // SEARCH BAR
  searchBar: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 16, marginTop: 10, paddingHorizontal: 12, height: 38,
    backgroundColor: Colors.surface, borderRadius: 10,
    borderWidth: 1, borderColor: Colors.borderLight,
  },
  searchInput: { flex: 1, fontSize: 13, color: Colors.textPrimary },
  centerWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 60 },
  loadingText: { marginTop: 10, fontSize: 13, color: Colors.textSecondary },
  emptyWrap: { alignItems: 'center', paddingTop: 60, paddingHorizontal: 30 },
  emptyText: { fontSize: 15, fontWeight: '700', color: Colors.textMuted, marginTop: 12 },
  emptySub: { fontSize: 12, color: Colors.textMuted, textAlign: 'center', marginTop: 4 },

  // KPI STATS BAR
  kpiContainer: {
    flexDirection: 'row', marginHorizontal: 16, marginTop: 12,
    backgroundColor: Colors.surface, borderRadius: 14, padding: 12,
    borderWidth: 1, borderColor: Colors.borderLight, gap: 8,
  },
  kpiBox: { flex: 1, alignItems: 'center' },
  kpiVal: { fontSize: 18, fontWeight: '800', color: Colors.textPrimary },
  kpiLbl: { fontSize: 11, color: Colors.textMuted, marginTop: 2, fontWeight: '600' },
  kpiSubLbl: { fontSize: 9, color: Colors.textSecondary, marginTop: 1 },

  // STATUS FILTER CHIPS
  statusFilterWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: 16,
    gap: 6,
    marginTop: 10,
  },
  filterChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  filterChipActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  filterChipActiveRed: {
    backgroundColor: '#c62828',
    borderColor: '#c62828',
  },
  filterChipActiveWarning: {
    backgroundColor: '#d97706',
    borderColor: '#d97706',
  },
  filterChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.textSecondary,
  },
  filterChipTextActive: {
    color: '#ffffff',
  },

  plannedBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 16, marginTop: 10, padding: 10, borderRadius: 10,
    backgroundColor: '#e8f5e9', borderWidth: 1, borderColor: '#c8e6c9',
  },
  plannedBannerText: { fontSize: 12, color: '#1b5e20' },

  // REGISTRATION STUDENT CARD
  regCard: {
    backgroundColor: Colors.surface, marginHorizontal: 16, marginTop: 10,
    padding: 14, borderRadius: 14, borderWidth: 1, borderColor: Colors.borderLight,
    elevation: 1, shadowColor: '#000', shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04, shadowRadius: 3,
  },
  regCardWarning: { borderColor: '#fca5a5', backgroundColor: '#fffbfa' },
  regCardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  stuName: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary },
  stuCode: { fontSize: 12, color: Colors.textSecondary, marginTop: 2 },
  statusBadge: {
    paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, borderWidth: 0.5,
  },
  statusBadgeText: { fontSize: 10, fontWeight: '700' },
  creditsBadge: { alignItems: 'flex-end' },
  creditsText: { fontSize: 15, fontWeight: '800', color: Colors.primary },
  creditsSub: { fontSize: 11, color: Colors.textMuted },
  warningRow: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#ffebee',
  },
  warningText: { fontSize: 12, color: '#c62828', fontWeight: '700' },
  okRow: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#e8f5e9',
  },
  okText: { fontSize: 12, color: '#2e7d32' },
  leaveRow: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#ffebee',
  },
  leaveText: { fontSize: 12, color: '#b71c1c', fontStyle: 'italic' },
  contactRow: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    marginTop: 8, paddingTop: 6, borderTopWidth: 0.5, borderTopColor: '#f1f5f9',
  },
  contactItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  contactText: { fontSize: 11, color: Colors.textMuted },

  // TUITION
  tuitionOverviewCard: {
    backgroundColor: Colors.surface, marginHorizontal: 16, marginTop: 12,
    borderRadius: 14, padding: 16, borderWidth: 1, borderColor: Colors.borderLight,
  },
  tuitionOverviewTitle: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary, textTransform: 'uppercase' },
  tuitionNote: { fontSize: 11, color: '#0288d1', marginTop: 4, fontStyle: 'italic', lineHeight: 16 },
  tuitionSummaryRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 },
  debtTotalVal: { fontSize: 20, fontWeight: '800', color: '#c62828' },
  debtTotalLbl: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
  paidTotalVal: { fontSize: 16, fontWeight: '700', color: '#2e7d32' },
  paidTotalLbl: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
  filterRow: { flexDirection: 'row', gap: 6, marginTop: 14, flexWrap: 'wrap' },
  tuitionCard: {
    backgroundColor: Colors.surface, marginHorizontal: 16, marginTop: 8,
    padding: 14, borderRadius: 14, borderWidth: 1, borderColor: Colors.borderLight,
  },
  tuitionCardMain: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  debtTag: { backgroundColor: '#ffebee', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  debtTagText: { color: '#c62828', fontWeight: '700', fontSize: 12 },
  settledTag: { backgroundColor: '#e8f5e9', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  settledTagText: { color: '#2e7d32', fontWeight: '700', fontSize: 12 },
  surplusTag: { backgroundColor: '#e1f5fe', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  surplusTagText: { color: '#0288d1', fontWeight: '700', fontSize: 12 },
  tuitionDetailRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#f5f5f5' },
  tuitionDetailText: { fontSize: 11, color: Colors.textMuted },

  // ALERTS
  alertCard: {
    backgroundColor: Colors.surface, marginHorizontal: 16, marginTop: 10,
    padding: 14, borderRadius: 14, borderWidth: 1, borderColor: Colors.borderLight,
  },
  alertCardUnread: { borderColor: Colors.primary, borderWidth: 1.5 },
  alertHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  alertCourseName: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary },
  alertMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
  alertCounts: { flexDirection: 'row', gap: 6 },
  countPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  countPillText: { fontSize: 11, fontWeight: '800' },
  alertTeacher: { fontSize: 12, color: Colors.textSecondary, marginTop: 8 },
  alertStudentList: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    padding: 10,
    marginTop: 10,
    gap: 6,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  alertStudentListTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  abnormalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  abnormalRowAbsent: {
    backgroundColor: '#fef2f2',
    borderColor: '#fecaca',
  },
  abnormalRowLate: {
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
  },
  abnormalStudentMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingRight: 8,
  },
  abnormalStatusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 5,
  },
  abnormalName: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
  abnormalCode: { fontSize: 11, color: Colors.textSecondary, fontWeight: '600' },
  abnormalNote: { fontSize: 11, color: '#dc2626', marginTop: 1, fontStyle: 'italic' },
  abnormalStatusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  badgeStatusAbsent: {
    backgroundColor: '#fee2e2',
  },
  badgeStatusLate: {
    backgroundColor: '#fef3c7',
  },
  abnormalStatusText: {
    fontSize: 11,
    fontWeight: '800',
  },
  textStatusAbsent: {
    color: '#b91c1c',
  },
  textStatusLate: {
    color: '#b45309',
  },
  markReadBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    alignSelf: 'flex-end', marginTop: 8,
  },
  markReadText: { fontSize: 12, color: Colors.primary, fontWeight: '600' },

  // MODAL
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalSheet: {
    backgroundColor: Colors.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20,
    padding: 20, paddingBottom: 40,
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 },
  modalTitle: { fontSize: 18, fontWeight: '800', color: Colors.textPrimary },
  modalSub: { fontSize: 13, color: Colors.textSecondary, marginTop: 2 },
  modalContact: { fontSize: 12, color: Colors.primary, marginTop: 4, fontWeight: '600' },
  modalCloseBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#f0f0f0', alignItems: 'center', justifyContent: 'center' },
  modalSection: { marginTop: 12 },
  modalSectionTitle: { fontSize: 13, fontWeight: '800', marginBottom: 8 },
  missingCourseItem: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#ffebee', padding: 10, borderRadius: 8, marginBottom: 6,
  },
  missingCourseName: { fontSize: 13, fontWeight: '700', color: '#c62828' },
  missingCourseCode: { fontSize: 11, color: '#b71c1c', marginTop: 1 },
  regCourseItem: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#f0f0f0',
  },
  regCourseName: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
  regCourseCode: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
  retakeTag: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  retakeTagText: { fontSize: 10, fontWeight: '700' },
});
