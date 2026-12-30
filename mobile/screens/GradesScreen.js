import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getGradesAll, getMyPendingSurveys, getMyRetakeClassOpportunities } from '../services/api';
import { Colors, getGradeColor } from '../theme/colors';
import CurriculumView from '../components/CurriculumView';
import RetakeSuggestionModal from '../components/RetakeSuggestionModal';
import SurveyScreen from './SurveyScreen';

function isCourseGradeCOrHigher(c) {
  if (!c) return false;
  const letter = String(c.letterGrade || '').trim().toUpperCase();
  if (['F', 'D', 'D+'].includes(letter)) return false;
  if (c.totalGrade4 != null && !Number.isNaN(Number(c.totalGrade4))) {
    return Number(c.totalGrade4) >= 2.0;
  }
  if (['A+', 'A', 'B+', 'B', 'C+', 'C', 'P', 'ĐẠT', 'DAT'].includes(letter)) {
    return true;
  }
  if (c.totalGrade10 != null && !Number.isNaN(Number(c.totalGrade10))) {
    return Number(c.totalGrade10) >= 5.5;
  }
  return false;
}

function classifyEnglishCourseSlot(c) {
  const code = String(c?.courseCode || '').toUpperCase().trim();
  const name = String(c?.courseName || '').toLowerCase().trim();
  if (code.startsWith('CDRTA') || name.includes('chuẩn đầu ra ngoại ngữ')) {
    return { slot: 'CDRTA', defaultName: 'Chứng chỉ CĐR Ngoại ngữ', order: 0 };
  }
  if (
    ['NN703011', 'ENG131', 'ENG121', 'ENG111'].includes(code) ||
    /\btiếng anh\s*1\b/i.test(name) ||
    /\banh văn\s*1\b/i.test(name)
  ) {
    return { slot: 'TA1', defaultName: 'Tiếng Anh 1', order: 1 };
  }
  if (
    ['NN703012', 'ENG132', 'ENG122', 'ENG112'].includes(code) ||
    /\btiếng anh\s*2\b/i.test(name) ||
    /\banh văn\s*2\b/i.test(name)
  ) {
    return { slot: 'TA2', defaultName: 'Tiếng Anh 2', order: 2 };
  }
  if (
    ['NN702013', 'NN703013', 'ENG133', 'ENG123', 'ENG113'].includes(code) ||
    /\btiếng anh\s*3\b/i.test(name) ||
    /\banh văn\s*3\b/i.test(name)
  ) {
    return { slot: 'TA3', defaultName: 'Tiếng Anh 3', order: 3 };
  }
  return { slot: code || name || 'TA_OTHER', defaultName: c?.courseName || 'Tiếng Anh', order: 4 };
}

function resolveGraduationStandards(semesterGroups = [], serverStandards = null) {
  const allCourses = (semesterGroups || []).flatMap((sem) => sem?.courses || []);
  if (allCourses.length === 0 && serverStandards) {
    return serverStandards;
  }

  const englishCodes = [
    'NN703011',
    'NN703012',
    'NN702013',
    'NN703013',
    'ENG131',
    'ENG132',
    'ENG133',
    'ENG111',
    'ENG112',
    'ENG113',
    'ENG121',
    'ENG122',
    'ENG123',
  ];
  const itCodes = ['GIN131', 'GIN121', 'GIN111', 'NN703008', 'NN702008'];

  const langCourses = allCourses.filter((c) => {
    const code = String(c?.courseCode || '').toUpperCase().trim();
    const name = String(c?.courseName || '').toLowerCase().trim();
    return (
      englishCodes.includes(code) ||
      code.startsWith('ENG') ||
      code.startsWith('CDRTA') ||
      name.includes('tiếng anh') ||
      name.includes('anh văn') ||
      name.includes('ngoại ngữ') ||
      name.includes('english')
    );
  });

  const itCourses = allCourses.filter((c) => {
    const code = String(c?.courseCode || '').toUpperCase().trim();
    const name = String(c?.courseName || '').toLowerCase().trim();
    return (
      itCodes.includes(code) ||
      code.startsWith('GIN') ||
      code.startsWith('CDRTH') ||
      code.startsWith('CDRIC3') ||
      name.includes('tin học đại cương') ||
      name.includes('nhập môn công nghệ số') ||
      (name.includes('công nghệ số') && name.includes('trí tuệ nhân tạo')) ||
      name.includes('chuẩn đầu ra tin học') ||
      name.includes('chứng chỉ tin học') ||
      name.includes('ic3')
    );
  });

  const slotMap = new Map();
  let hasDirectLangCert = false;

  for (const c of langCourses) {
    const { slot, defaultName, order } = classifyEnglishCourseSlot(c);
    if (slot === 'CDRTA' && isCourseGradeCOrHigher(c)) {
      hasDirectLangCert = true;
    }
    const existing = slotMap.get(slot);
    const score4 = c.totalGrade4 != null ? Number(c.totalGrade4) : -1;
    const prevScore4 = existing?.score4 != null ? Number(existing.score4) : -1;
    if (!existing || score4 > prevScore4 || (isCourseGradeCOrHigher(c) && !existing.isMet)) {
      slotMap.set(slot, {
        slot,
        order,
        courseCode: c.courseCode || slot,
        courseName: c.courseName || defaultName,
        letterGrade: c.letterGrade || null,
        score4: c.totalGrade4 ?? null,
        isStudied: Boolean(c.letterGrade || c.totalGrade4 != null || c.totalGrade10 != null),
        isMet: isCourseGradeCOrHigher(c),
      });
    }
  }

  const standardSlots = [
    { slot: 'TA1', defaultCode: 'NN703011', defaultName: 'Tiếng Anh 1', order: 1 },
    { slot: 'TA2', defaultCode: 'NN703012', defaultName: 'Tiếng Anh 2', order: 2 },
    { slot: 'TA3', defaultCode: 'NN702013', defaultName: 'Tiếng Anh 3', order: 3 },
  ];

  const structuredLangCourses = standardSlots.map((std) => {
    const found = slotMap.get(std.slot);
    if (found) return found;
    return {
      slot: std.slot,
      order: std.order,
      courseCode: std.defaultCode,
      courseName: std.defaultName,
      letterGrade: null,
      score4: null,
      isStudied: false,
      isMet: false,
    };
  });

  for (const [slotKey, item] of slotMap.entries()) {
    if (!['TA1', 'TA2', 'TA3', 'CDRTA'].includes(slotKey)) {
      structuredLangCourses.push(item);
    }
  }

  const passedLangItems = Array.from(slotMap.values()).filter(
    (item) => item.slot !== 'CDRTA' && item.isMet
  );
  const studiedLangItems = Array.from(slotMap.values()).filter(
    (item) => item.slot !== 'CDRTA' && item.isStudied
  );

  const requiredLangCount = 3;
  const passedLangCount = passedLangItems.length;
  const isLangPassed = hasDirectLangCert || passedLangCount >= requiredLangCount;

  const langShortStatus = isLangPassed
    ? hasDirectLangCert && passedLangCount < requiredLangCount
      ? 'Đạt chuẩn CĐR'
      : `Đạt (${passedLangCount}/${requiredLangCount} môn ≥ C)`
    : studiedLangItems.length > 0
    ? `Chưa đạt (${passedLangCount}/${requiredLangCount} môn ≥ C)`
    : `Chưa học (0/${requiredLangCount} môn)`;

  const passedITCourses = itCourses.filter(isCourseGradeCOrHigher);
  const isITPassed = passedITCourses.length > 0;
  let topIT = null;
  if (passedITCourses.length > 0) {
    topIT = [...passedITCourses].sort(
      (a, b) => (Number(b.totalGrade4) || 0) - (Number(a.totalGrade4) || 0)
    )[0];
  }
  const latestIT = topIT || itCourses[0] || null;

  const itShortStatus = isITPassed
    ? `Đạt (Điểm ${topIT.letterGrade})`
    : latestIT?.letterGrade
    ? `Chưa đạt (Điểm ${latestIT.letterGrade})`
    : 'Chưa học';

  const itDetailText = isITPassed
    ? `Môn: ${topIT.courseName} — Điểm ${topIT.letterGrade} (Đạt chuẩn ≥ C)`
    : latestIT
    ? `Môn: ${latestIT.courseName} — Điểm ${latestIT.letterGrade || 'Chưa có'} (Yêu cầu đạt từ C trở lên)`
    : 'Yêu cầu: Tin học đại cương hoặc Nhập môn Công nghệ số và Trí tuệ nhân tạo đạt từ C trở lên';

  return {
    foreignLanguage: {
      ...(serverStandards?.foreignLanguage || {}),
      isPassed: isLangPassed,
      passedCount: passedLangCount,
      requiredCount: requiredLangCount,
      shortStatus: langShortStatus,
      courses:
        Array.isArray(serverStandards?.foreignLanguage?.courses) &&
        serverStandards.foreignLanguage.courses.length >= 3
          ? serverStandards.foreignLanguage.courses
          : structuredLangCourses,
    },
    informationTechnology: {
      ...(serverStandards?.informationTechnology || {}),
      isPassed: isITPassed,
      courseCode: latestIT?.courseCode || serverStandards?.informationTechnology?.courseCode || null,
      courseName: latestIT?.courseName || serverStandards?.informationTechnology?.courseName || null,
      letterGrade: latestIT?.letterGrade || serverStandards?.informationTechnology?.letterGrade || null,
      shortStatus: serverStandards?.informationTechnology?.shortStatus || itShortStatus,
      detailText: serverStandards?.informationTechnology?.detailText || itDetailText,
    },
  };
}

export default function GradesScreen({ user, route }) {
  const [semesterGroups, setSemesterGroups] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [expandedSemesters, setExpandedSemesters] = useState({});
  const [activeTab, setActiveTab] = useState(route?.params?.initialTab || 'grades'); // 'grades' | 'curriculum' | 'surveys'
  const [selectedYearFilter, setSelectedYearFilter] = useState('ALL');
  const [selectedSemFilter, setSelectedSemFilter] = useState('ALL');
  const [pendingSurveys, setPendingSurveys] = useState(null);
  const [retakeOpps, setRetakeOpps] = useState([]);
  const [retakeSummary, setRetakeSummary] = useState(null);
  const [retakeModalVisible, setRetakeModalVisible] = useState(false);
  const [retakeModalFilter, setRetakeModalFilter] = useState('ALL');
  const [retakeFocusCode, setRetakeFocusCode] = useState(null);

  useEffect(() => {
    if (route?.params?.initialTab) {
      setActiveTab(route.params.initialTab);
    }
  }, [route?.params?.initialTab]);

  const loadPendingSurveys = useCallback(async () => {
    const res = await getMyPendingSurveys();
    if (res.success) setPendingSurveys(res.data);
  }, []);

  const loadRetakeSuggestions = useCallback(async () => {
    const res = await getMyRetakeClassOpportunities();
    if (res.success) {
      setRetakeOpps(res.data || []);
      setRetakeSummary(res.summary || null);
    }
  }, []);

  useEffect(() => {
    loadPendingSurveys();
    loadRetakeSuggestions();
  }, [loadPendingSurveys, loadRetakeSuggestions]);

  const loadData = async (force = false) => {
    const res = await getGradesAll(force);
    if (res.success) {
      setSemesterGroups(res.data || []);
      setSummary(res.summary || null);
      // Auto-expand all semesters
      const expanded = {};
      (res.data || []).forEach((_, idx) => { expanded[idx] = true; });
      setExpandedSemesters(expanded);
    }
  };

  useEffect(() => {
    loadData().finally(() => setLoading(false));
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([loadData(true), loadPendingSurveys(), loadRetakeSuggestions()]);
    setRefreshing(false);
  }, [loadPendingSurveys, loadRetakeSuggestions]);

  const retakeByCode = React.useMemo(() => {
    const m = new Map();
    for (const opp of retakeOpps || []) {
      const code = String(opp.courseCode || '').trim().toUpperCase();
      if (!code) continue;
      if (!m.has(code) || (opp.priority || 9) < (m.get(code).priority || 9)) {
        m.set(code, opp);
      }
    }
    return m;
  }, [retakeOpps]);

  const openRetakeModal = (filter = 'ALL', focusCode = null) => {
    setRetakeModalFilter(filter);
    setRetakeFocusCode(focusCode);
    setRetakeModalVisible(true);
  };

  const toggleSemester = (idx) => {
    setExpandedSemesters(prev => ({ ...prev, [idx]: !prev[idx] }));
  };

  // GPA Card với 4 chỉ số thống kê & Thanh tiến độ tốt nghiệp
  const GPACard = ({
    gpa,
    gpa10,
    totalCourses,
    totalSemesters,
    creditsStudied,
    creditsAccumulated,
    failedCredits,
    totalRequiredCredits,
    graduationProgress,
    graduationStandards
  }) => {
    const gpaLabel = gpa ? Number(gpa).toFixed(2) : '--';
    const gpa10Label = gpa10 ? Number(gpa10).toFixed(2) : '--';

    let gpaStatus = { text: 'Chưa có dữ liệu', color: Colors.textMuted };
    if (gpa >= 3.6) gpaStatus = { text: 'Xuất sắc', color: Colors.gradeA };
    else if (gpa >= 3.2) gpaStatus = { text: 'Giỏi', color: Colors.gradeA };
    else if (gpa >= 2.5) gpaStatus = { text: 'Khá', color: Colors.gradeB };
    else if (gpa >= 2.0) gpaStatus = { text: 'Trung bình', color: Colors.gradeC };
    else if (gpa >= 1.0) gpaStatus = { text: 'Yếu', color: Colors.gradeD };
    else if (gpa !== null && gpa !== undefined) gpaStatus = { text: 'Kém', color: Colors.gradeF };

    const progressVal = Number(graduationProgress) || 0;

    return (
      <View style={styles.gpaCard}>
        {/* Top Section: CPA Circle + 4 Stats Grid */}
        <View style={styles.gpaTopRow}>
          {/* CPA Circle */}
          <View style={styles.gpaCircleWrap}>
            <View style={[styles.gpaCircleOuter, { borderColor: gpaStatus.color + '30' }]}>
              <View style={[styles.gpaCircleInner, { borderColor: gpaStatus.color }]}>
                <Text style={[styles.gpaValue, { color: gpaStatus.color }]}>{gpaLabel}</Text>
                <Text style={styles.gpaScale}>/4.0</Text>
              </View>
            </View>
            <Text style={[styles.gpaStatusText, { color: gpaStatus.color }]}>{gpaStatus.text}</Text>
            <Text style={styles.gpa10SubText}>Hệ 10: {gpa10Label}</Text>
          </View>

          {/* Stats 2x2 Grid */}
          <View style={styles.gpaStatsGrid}>
            <View style={styles.statGridRow}>
              <View style={styles.gpaStatItem}>
                <View style={styles.statIconBadge}>
                  <Ionicons name="book-outline" size={13} color={Colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.gpaStatValue}>{totalCourses || 0}</Text>
                  <Text style={styles.gpaStatLabel} numberOfLines={1}>Số môn học</Text>
                </View>
              </View>

              <View style={styles.gpaStatItem}>
                <View style={[styles.statIconBadge, { backgroundColor: Colors.accentBlue + '15' }]}>
                  <Ionicons name="calendar-outline" size={13} color={Colors.accentBlue} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.gpaStatValue}>{totalSemesters || 0}</Text>
                  <Text style={styles.gpaStatLabel} numberOfLines={1}>Số học kỳ</Text>
                </View>
              </View>
            </View>

            <View style={styles.statGridRow}>
              <View style={styles.gpaStatItem}>
                <View style={[styles.statIconBadge, { backgroundColor: Colors.accentOrange + '15' }]}>
                  <Ionicons name="layers-outline" size={13} color={Colors.accentOrange} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.gpaStatValue}>{creditsStudied || 0}</Text>
                  <Text style={styles.gpaStatLabel} numberOfLines={1}>TC đã học</Text>
                </View>
              </View>

              <View style={styles.gpaStatItem}>
                <View style={[styles.statIconBadge, { backgroundColor: Colors.success + '15' }]}>
                  <Ionicons name="checkmark-circle-outline" size={13} color={Colors.success} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.gpaStatValue, { color: Colors.success }]}>{creditsAccumulated || 0}</Text>
                  <Text style={styles.gpaStatLabel} numberOfLines={1}>TC tích lũy</Text>
                </View>
              </View>
            </View>
          </View>
        </View>

        {/* Divider */}
        <View style={styles.gpaCardDivider} />

        {/* Graduation Progress Section */}
        <View style={styles.progressSection}>
          <View style={styles.progressHeader}>
            <View style={styles.progressHeaderLeft}>
              <Ionicons name="school" size={16} color={Colors.primary} />
              <Text style={styles.progressTitle}>Tiến độ tốt nghiệp</Text>
            </View>
            <View style={styles.progressPercentBadge}>
              <Text style={styles.progressPercentText}>{progressVal.toFixed(1)}%</Text>
            </View>
          </View>

          {/* Progress Bar */}
          <View style={styles.progressBarTrack}>
            <View
              style={[
                styles.progressBarFill,
                { width: `${Math.min(100, Math.max(0, progressVal))}%` }
              ]}
            />
          </View>

          <View style={styles.progressFooter}>
            <Text style={styles.progressFooterText}>
              Đã tích lũy <Text style={{ fontWeight: '700', color: Colors.textPrimary }}>{creditsAccumulated || 0}</Text> / {totalRequiredCredits || 150} tín chỉ
            </Text>
            {failedCredits > 0 && (
              <Text style={styles.progressFailedText}>
                (Trừ {failedCredits} TC môn F)
              </Text>
            )}
          </View>
        </View>

        {/* Chuẩn đầu ra Tốt nghiệp (Ngoại ngữ & Tin học) */}
        {graduationStandards && (
          <>
            <View style={styles.gpaCardDivider} />
            <View style={styles.progressSection}>
              <View style={styles.progressHeader}>
                <View style={styles.progressHeaderLeft}>
                  <Ionicons name="ribbon-outline" size={16} color={Colors.primary} />
                  <Text style={styles.progressTitle}>Chuẩn đầu ra tốt nghiệp</Text>
                </View>
              </View>

              <View style={{ marginTop: 6, gap: 8 }}>
                {/* 1. Chuẩn Ngoại ngữ: 3 học phần Tiếng Anh đạt C trở lên */}
                <View
                  style={[
                    styles.standardCard,
                    graduationStandards.foreignLanguage?.isPassed
                      ? styles.standardCardPassed
                      : styles.standardCardPending,
                  ]}
                >
                  <View style={styles.standardCardHeader}>
                    <View style={styles.standardTitleRow}>
                      <Ionicons
                        name={
                          graduationStandards.foreignLanguage?.isPassed
                            ? 'checkmark-circle'
                            : 'alert-circle'
                        }
                        size={16}
                        color={
                          graduationStandards.foreignLanguage?.isPassed
                            ? Colors.success
                            : Colors.accentOrange
                        }
                      />
                      <Text style={styles.standardBadgeLabel}>
                        Chuẩn Ngoại ngữ (3 học phần TA ≥ C)
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.standardStatusPill,
                        {
                          backgroundColor: graduationStandards.foreignLanguage?.isPassed
                            ? '#DCFCE7'
                            : '#FEF3C7',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.standardBadgeStatus,
                          {
                            color: graduationStandards.foreignLanguage?.isPassed
                              ? '#15803D'
                              : '#B45309',
                          },
                        ]}
                      >
                        {graduationStandards.foreignLanguage?.shortStatus ||
                          (graduationStandards.foreignLanguage?.isPassed ? 'Đạt' : 'Chưa đạt')}
                      </Text>
                    </View>
                  </View>

                  {Array.isArray(graduationStandards.foreignLanguage?.courses) &&
                  graduationStandards.foreignLanguage.courses.length > 0 ? (
                    <View style={styles.standardCourseChipsWrap}>
                      {graduationStandards.foreignLanguage.courses.map((c, idx) => {
                        const chipMet = Boolean(c.isMet);
                        const chipStudied = Boolean(c.letterGrade);
                        return (
                          <View
                            key={c.slot || c.courseCode || idx}
                            style={[
                              styles.standardCourseChip,
                              chipMet
                                ? styles.standardCourseChipMet
                                : chipStudied
                                ? styles.standardCourseChipFailed
                                : styles.standardCourseChipUnstudied,
                            ]}
                          >
                            <Ionicons
                              name={
                                chipMet
                                  ? 'checkmark-circle'
                                  : chipStudied
                                  ? 'close-circle'
                                  : 'time-outline'
                              }
                              size={13}
                              color={chipMet ? '#15803D' : chipStudied ? '#DC2626' : '#64748B'}
                            />
                            <Text
                              style={[
                                styles.standardCourseChipText,
                                {
                                  color: chipMet
                                    ? '#166534'
                                    : chipStudied
                                    ? '#B91C1C'
                                    : '#475569',
                                },
                              ]}
                            >
                              {c.courseName}: {c.letterGrade ? `Điểm ${c.letterGrade}` : 'Chưa học'}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  ) : (
                    <Text style={styles.standardDetailText}>
                      {graduationStandards.foreignLanguage?.detailText ||
                        graduationStandards.foreignLanguage?.statusText ||
                        'Yêu cầu đủ 3 học phần Tiếng Anh 1, 2, 3 đạt từ điểm C trở lên'}
                    </Text>
                  )}
                </View>

                {/* 2. Chuẩn Tin học: Tin học đại cương hoặc Nhập môn CNS & TTNT đạt C trở lên */}
                <View
                  style={[
                    styles.standardCard,
                    graduationStandards.informationTechnology?.isPassed
                      ? styles.standardCardPassed
                      : styles.standardCardPending,
                  ]}
                >
                  <View style={styles.standardCardHeader}>
                    <View style={styles.standardTitleRow}>
                      <Ionicons
                        name={
                          graduationStandards.informationTechnology?.isPassed
                            ? 'checkmark-circle'
                            : 'alert-circle'
                        }
                        size={16}
                        color={
                          graduationStandards.informationTechnology?.isPassed
                            ? Colors.success
                            : Colors.accentOrange
                        }
                      />
                      <Text style={styles.standardBadgeLabel}>
                        Chuẩn Tin học (THĐC / CNS & AI ≥ C)
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.standardStatusPill,
                        {
                          backgroundColor: graduationStandards.informationTechnology?.isPassed
                            ? '#DCFCE7'
                            : '#FEF3C7',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.standardBadgeStatus,
                          {
                            color: graduationStandards.informationTechnology?.isPassed
                              ? '#15803D'
                              : '#B45309',
                          },
                        ]}
                      >
                        {graduationStandards.informationTechnology?.shortStatus ||
                          (graduationStandards.informationTechnology?.isPassed
                            ? `Đạt (Điểm ${graduationStandards.informationTechnology?.letterGrade || 'C'})`
                            : 'Chưa đạt')}
                      </Text>
                    </View>
                  </View>

                  <Text style={styles.standardDetailText}>
                    {graduationStandards.informationTechnology?.courseName
                      ? `Môn: ${graduationStandards.informationTechnology.courseName} — Điểm ${
                          graduationStandards.informationTechnology.letterGrade || 'Chưa có'
                        } (${
                          graduationStandards.informationTechnology.isPassed
                            ? 'Đạt chuẩn ≥ C'
                            : 'Cần đạt từ C trở lên'
                        })`
                      : graduationStandards.informationTechnology?.detailText ||
                        'Yêu cầu: Tin học đại cương hoặc Nhập môn Công nghệ số và Trí tuệ nhân tạo đạt từ C trở lên'}
                  </Text>
                </View>
              </View>
            </View>
          </>
        )}
      </View>
    );
  };

  // Hiển thị tên kỳ dễ đọc
  const formatSemesterName = (semester, schoolYear) => {
    const semNum = semester?.replace('HocKy', '') || '?';
    return `Học kỳ ${semNum} (${schoolYear || ''})`;
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.loadingWrap}>
          <ActivityIndicator size="large" color={Colors.primary} />
          <Text style={styles.loadingText}>Đang tải bảng điểm...</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* Segment Control */}
      <View style={styles.topBar}>
        <View style={styles.segmentWrap}>
          <TouchableOpacity
            style={[styles.segmentBtn, activeTab === 'grades' && styles.segmentBtnActive]}
            onPress={() => setActiveTab('grades')}
            activeOpacity={0.8}
          >
            <Ionicons
              name={activeTab === 'grades' ? 'trophy' : 'trophy-outline'}
              size={14}
              color={activeTab === 'grades' ? Colors.textOnPrimary : Colors.textSecondary}
            />
            <Text style={[styles.segmentText, activeTab === 'grades' && styles.segmentTextActive]}>
              Bảng Điểm
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.segmentBtn, activeTab === 'curriculum' && styles.segmentBtnActive]}
            onPress={() => setActiveTab('curriculum')}
            activeOpacity={0.8}
          >
            <Ionicons
              name={activeTab === 'curriculum' ? 'school' : 'school-outline'}
              size={14}
              color={activeTab === 'curriculum' ? Colors.textOnPrimary : Colors.textSecondary}
            />
            <Text style={[styles.segmentText, activeTab === 'curriculum' && styles.segmentTextActive]}>
              CTĐT
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.segmentBtn, activeTab === 'surveys' && styles.segmentBtnActive]}
            onPress={() => setActiveTab('surveys')}
            activeOpacity={0.8}
          >
            <Ionicons
              name={activeTab === 'surveys' ? 'clipboard' : 'clipboard-outline'}
              size={14}
              color={activeTab === 'surveys' ? Colors.textOnPrimary : Colors.textSecondary}
            />
            <Text style={[styles.segmentText, activeTab === 'surveys' && styles.segmentTextActive]}>
              Khảo Sát
            </Text>
            {(pendingSurveys?.totalPendingCount || 0) > 0 && (
              <View style={[styles.segmentBadge, activeTab === 'surveys' && { backgroundColor: '#fff' }]}>
                <Text style={[styles.segmentBadgeText, activeTab === 'surveys' && { color: Colors.primary }]}>
                  {pendingSurveys.totalPendingCount}
                </Text>
              </View>
            )}
          </TouchableOpacity>
        </View>
      </View>

      {activeTab === 'curriculum' ? (
        <CurriculumView user={user} />
      ) : activeTab === 'surveys' ? (
        <SurveyScreen
          user={user}
          embedded
          onSurveyCompleted={() => {
            loadPendingSurveys();
            onRefresh();
          }}
        />
      ) : (
      <ScrollView
        contentContainerStyle={{ paddingBottom: 24 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} />
        }
      >
        {/* Banner Khảo sát học phần đang mở */}
        {(pendingSurveys?.totalPendingCount || 0) > 0 && (
          <TouchableOpacity
            style={{
              marginHorizontal: 16,
              marginTop: 12,
              backgroundColor: '#fef2f2',
              borderColor: '#fca5a5',
              borderWidth: 1.5,
              borderRadius: 14,
              padding: 12,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
            }}
            activeOpacity={0.85}
            onPress={() => setActiveTab('surveys')}
          >
            <Ionicons name="clipboard" size={24} color="#dc2626" />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13, fontWeight: '800', color: '#991b1b' }}>
                Bạn còn {pendingSurveys.totalPendingCount} phiếu khảo sát chưa hoàn thành
              </Text>
              <Text style={{ fontSize: 11, color: '#7f1d1d', marginTop: 2 }}>
                Hoàn thành khảo sát để xem điểm các học phần.
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color="#dc2626" />
          </TouchableOpacity>
        )}

        {/* GPA Summary Card */}
        <GPACard
          gpa={summary?.cumulativeGPA}
          gpa10={summary?.cumulativeGPA10}
          totalCourses={summary?.totalCourses}
          totalSemesters={summary?.totalSemesters}
          creditsStudied={summary?.creditsStudied}
          creditsAccumulated={summary?.creditsAccumulated}
          failedCredits={summary?.failedCredits}
          totalRequiredCredits={summary?.totalRequiredCredits}
          graduationProgress={summary?.graduationProgress}
          graduationStandards={resolveGraduationStandards(
            semesterGroups,
            summary?.graduationStandards
          )}
        />

        {/* Gợi ý Học lại (F / CĐR < C) & Học cải thiện (D / D+ / C) có lớp sắp mở kỳ tới */}
        {retakeOpps.length > 0 && (() => {
          const reqCount = retakeSummary?.requiredCount ?? retakeOpps.filter((o) => o.category === 'required').length;
          const impDCount = retakeSummary?.improveDCount ?? retakeOpps.filter((o) => o.suggestionType === 'improve_d').length;
          const impCCount = retakeSummary?.improveCCount ?? retakeOpps.filter((o) => o.suggestionType === 'improve_c').length;
          const hasRequired = reqCount > 0;
          const sampleTerm = retakeOpps[0]?.schoolYear
            ? `HK${retakeOpps[0].semester || ''} ${retakeOpps[0].schoolYear}`
            : 'kỳ sắp tới';
          return (
            <TouchableOpacity
              style={{
                marginHorizontal: 16,
                marginBottom: 12,
                padding: 13,
                borderRadius: 14,
                backgroundColor: hasRequired ? '#FEF2F2' : '#EFF6FF',
                borderWidth: 1,
                borderColor: hasRequired ? '#FECACA' : '#BFDBFE',
              }}
              activeOpacity={0.85}
              onPress={() => openRetakeModal(hasRequired ? 'required' : 'ALL', null)}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons
                  name={hasRequired ? 'book' : 'trending-up'}
                  size={20}
                  color={hasRequired ? '#DC2626' : '#1D4ED8'}
                />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 13, fontWeight: '800', color: hasRequired ? '#991B1B' : '#1E3A8A' }}>
                    Gợi ý học lại &amp; cải thiện ({sampleTerm})
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
                    {[
                      reqCount > 0 ? `${reqCount} môn học lại (F/CĐR)` : null,
                      impDCount > 0 ? `${impDCount} môn D/D+` : null,
                      impCCount > 0 ? `${impCCount} môn C cải thiện` : null,
                    ]
                      .filter(Boolean)
                      .join(' • ')}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={hasRequired ? '#DC2626' : '#1D4ED8'} />
              </View>
            </TouchableOpacity>
          );
        })()}

        {/* Filter Bar */}
        {semesterGroups.length > 0 && (
          <View style={styles.filterSection}>
            {/* Year Filters */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterScroll}>
              <Text style={styles.filterLabel}>Năm:</Text>
              {['ALL', ...new Set(semesterGroups.map(g => g.schoolYear).filter(Boolean))].map((yr, yIdx) => (
                <TouchableOpacity
                  key={yIdx}
                  style={[styles.filterChip, selectedYearFilter === yr && styles.filterChipActive]}
                  onPress={() => setSelectedYearFilter(yr)}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.filterChipText, selectedYearFilter === yr && styles.filterChipTextActive]}>
                    {yr === 'ALL' ? 'Tất cả năm' : yr}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            {/* Semester Filters */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.filterScroll, { marginTop: 6 }]}>
              <Text style={styles.filterLabel}>Kỳ:</Text>
              {[
                { id: 'ALL', label: 'Tất cả HK' },
                { id: 'HocKy1', label: 'Học kỳ 1' },
                { id: 'HocKy2', label: 'Học kỳ 2' }
              ].map((semItem, sIdx) => (
                <TouchableOpacity
                  key={sIdx}
                  style={[styles.filterChip, selectedSemFilter === semItem.id && styles.filterChipActive]}
                  onPress={() => setSelectedSemFilter(semItem.id)}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.filterChipText, selectedSemFilter === semItem.id && styles.filterChipTextActive]}>
                    {semItem.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        )}

        {/* Semester Groups */}
        {(() => {
          const filteredGroups = semesterGroups.filter(g => {
            const matchYear = selectedYearFilter === 'ALL' || g.schoolYear === selectedYearFilter;
            const matchSem = selectedSemFilter === 'ALL' || g.semester === selectedSemFilter;
            return matchYear && matchSem;
          });

          if (filteredGroups.length === 0) {
            return (
              <View style={styles.emptyWrap}>
                <Ionicons name="funnel-outline" size={48} color={Colors.textMuted} />
                <Text style={styles.emptyText}>Không tìm thấy kết quả phù hợp với bộ lọc!</Text>
              </View>
            );
          }

          return filteredGroups.map((group, idx) => {
            const isExpanded = expandedSemesters[idx] !== false;
            const semCourses = group.courses || [];
            
            // Tính số TC nếu backend chưa enrich
            const studiedCredits = group.creditsStudied != null
              ? group.creditsStudied
              : semCourses.reduce((sum, c) => sum + (Number(c.credits) || 0), 0);
              
            const accumulatedCredits = group.creditsAccumulated != null
              ? group.creditsAccumulated
              : semCourses.filter(c => c.letterGrade !== 'F' && c.totalGrade4 > 0).reduce((sum, c) => sum + (Number(c.credits) || 0), 0);
              
            const failedCreds = group.failedCredits != null ? group.failedCredits : (studiedCredits - accumulatedCredits);

            // Điểm GPA HK
            const semGpaDisplay = group.semesterGPA != null ? group.semesterGPA.toFixed(2) : null;
            const cumGpaDisplay = group.cumulativeGPA != null ? group.cumulativeGPA.toFixed(2) : null;

            return (
              <View key={idx} style={styles.semesterGroup}>
                <TouchableOpacity style={styles.semesterHeader} onPress={() => toggleSemester(idx)} activeOpacity={0.7}>
                  <View style={styles.semesterHeaderLeft}>
                    <Ionicons name={isExpanded ? 'chevron-down' : 'chevron-forward'} size={18} color={Colors.primary} />
                    <View style={{ marginLeft: 8, flex: 1 }}>
                      <Text style={styles.semesterName}>{formatSemesterName(group.semester, group.schoolYear)}</Text>
                      <Text style={styles.semesterSubDesc}>
                        {semCourses.length} môn • {studiedCredits} TC {failedCreds > 0 ? `(TL: ${accumulatedCredits} TC)` : ''}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.semesterHeaderRight}>
                    {semGpaDisplay && (
                      <View style={[styles.semGpaBadge, { backgroundColor: getGradeColor(Number(semGpaDisplay) >= 3.2 ? 'A' : Number(semGpaDisplay) >= 2.5 ? 'B' : 'C') + '15' }]}>
                        <Text style={[styles.semGpaText, { color: getGradeColor(Number(semGpaDisplay) >= 3.2 ? 'A' : Number(semGpaDisplay) >= 2.5 ? 'B' : 'C') }]}>
                          GPA: {semGpaDisplay}
                        </Text>
                      </View>
                    )}
                  </View>
                </TouchableOpacity>

                {/* Semester Summary Strip (khi mở rộng) */}
                {isExpanded && (
                  <View style={styles.semSummaryStrip}>
                    <View style={styles.semSummaryCol}>
                      <Text style={styles.semSummaryVal}>{studiedCredits} TC</Text>
                      <Text style={styles.semSummaryLbl}>Đã học</Text>
                    </View>
                    <View style={styles.semSummaryDivider} />
                    <View style={styles.semSummaryCol}>
                      <Text style={[styles.semSummaryVal, { color: Colors.success }]}>{accumulatedCredits} TC</Text>
                      <Text style={styles.semSummaryLbl}>Tích lũy</Text>
                    </View>
                    <View style={styles.semSummaryDivider} />
                    <View style={styles.semSummaryCol}>
                      <Text style={[styles.semSummaryVal, { color: Colors.primary }]}>{semGpaDisplay || '--'}</Text>
                      <Text style={styles.semSummaryLbl}>GPA HK</Text>
                    </View>
                    <View style={styles.semSummaryDivider} />
                    <View style={styles.semSummaryCol}>
                      <Text style={[styles.semSummaryVal, { color: Colors.accentPurple }]}>{cumGpaDisplay || '--'}</Text>
                      <Text style={styles.semSummaryLbl}>CPA lũy kế</Text>
                    </View>
                  </View>
                )}

                {/* Danh sách các môn học trong kỳ */}
                {isExpanded && semCourses.map((course, cIdx) => {
                  const isLocked = Boolean(course.surveyLocked);
                  const gradeColor = isLocked ? '#d97706' : getGradeColor(course.letterGrade);
                  const isFailed = !isLocked && course.letterGrade === 'F';

                  return (
                    <View key={cIdx} style={[styles.gradeCard, isFailed && styles.gradeCardFailed]}>
                      <View style={styles.gradeCardHeader}>
                        <View style={{ flex: 1, marginRight: 8 }}>
                          <Text style={styles.gradeCourseName} numberOfLines={2}>{course.courseName}</Text>
                          <View style={styles.courseMetaRow}>
                            {course.courseCode ? (
                              <Text style={styles.courseCodeText}>{course.courseCode}</Text>
                            ) : null}
                            <View style={styles.creditsPill}>
                              <Text style={styles.creditsPillText}>{course.credits || 0} tín chỉ</Text>
                            </View>
                          </View>
                        </View>
                        {isLocked ? (
                          <View style={[styles.letterBadge, { backgroundColor: '#fef3c7' }]}>
                            <Ionicons name="lock-closed" size={16} color="#b45309" />
                          </View>
                        ) : (
                          <View style={[styles.letterBadge, { backgroundColor: gradeColor + '15' }]}>
                            <Text style={[styles.letterText, { color: gradeColor }]}>
                              {course.letterGrade || '-'}
                            </Text>
                          </View>
                        )}
                      </View>

                      {isLocked ? (
                        <TouchableOpacity
                          style={{
                            marginTop: 8,
                            backgroundColor: '#fffbeb',
                            borderColor: '#fcd34d',
                            borderWidth: 1,
                            borderRadius: 10,
                            paddingHorizontal: 12,
                            paddingVertical: 9,
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                          activeOpacity={0.8}
                          onPress={() => setActiveTab('surveys')}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                            <Ionicons name="clipboard-outline" size={15} color="#b45309" />
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#92400e', flex: 1 }}>
                              {course.surveyMessage || 'Hoàn thành khảo sát học phần để mở khóa điểm'}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 11, fontWeight: '800', color: '#b45309' }}>
                            Đánh giá →
                          </Text>
                        </TouchableOpacity>
                      ) : (
                        <>
                          {/* Cảnh báo môn F */}
                          {isFailed && (
                            <View style={styles.failedNotice}>
                              <Ionicons name="alert-circle-outline" size={13} color={Colors.gradeF} />
                              <Text style={styles.failedNoticeText}>
                                Môn học chưa đạt (F) — Không được tính vào tín chỉ tích lũy
                              </Text>
                            </View>
                          )}

                          {/* Gợi ý lớp sắp mở kỳ tới cho môn F / D / D+ / C */}
                          {(() => {
                            const codeKey = String(course.courseCode || '').trim().toUpperCase();
                            const opp = codeKey ? retakeByCode.get(codeKey) : null;
                            const courseLetter = String(course.letterGrade || '').trim().toUpperCase();
                            if (!opp || !['F', 'D', 'D+', 'C'].includes(courseLetter)) return null;
                            const isReq = opp.category === 'required';
                            const termShort = opp.semester ? `HK${opp.semester}` : 'kỳ tới';
                            return (
                              <TouchableOpacity
                                style={{
                                  marginTop: 6,
                                  marginBottom: 4,
                                  paddingHorizontal: 10,
                                  paddingVertical: 6,
                                  borderRadius: 8,
                                  backgroundColor: isReq ? '#FEF2F2' : '#EFF6FF',
                                  borderWidth: 1,
                                  borderColor: isReq ? '#FECACA' : '#BFDBFE',
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 6,
                                }}
                                activeOpacity={0.8}
                                onPress={() => openRetakeModal('ALL', codeKey)}
                              >
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1 }}>
                                  <Ionicons
                                    name={isReq ? 'school-outline' : 'trending-up-outline'}
                                    size={13}
                                    color={isReq ? '#DC2626' : '#1D4ED8'}
                                  />
                                  <Text
                                    style={{
                                      fontSize: 11,
                                      fontWeight: '700',
                                      color: isReq ? '#991B1B' : '#1E40AF',
                                      flex: 1,
                                    }}
                                    numberOfLines={1}
                                  >
                                    {opp.isWishRound
                                      ? `Mở ĐK nguyện vọng (${termShort})`
                                      : `Mở ${opp.openClassCount} lớp (${termShort}) • ${
                                          isReq ? 'Học lại' : 'Cải thiện'
                                        }`}
                                  </Text>
                                </View>
                                <Ionicons name="chevron-forward" size={14} color={isReq ? '#DC2626' : '#1D4ED8'} />
                              </TouchableOpacity>
                            );
                          })()}

                          <View style={styles.gradeGrid}>
                            <View style={styles.gradeCol}>
                              <Text style={styles.gradeColVal}>{course.processGrade ?? '-'}</Text>
                              <Text style={styles.gradeColLbl}>CC</Text>
                            </View>
                            <View style={styles.gradeColDivider} />
                            <View style={styles.gradeCol}>
                              <Text style={styles.gradeColVal}>{course.midtermGrade ?? '-'}</Text>
                              <Text style={styles.gradeColLbl}>GK</Text>
                            </View>
                            <View style={styles.gradeColDivider} />
                            <View style={styles.gradeCol}>
                              <Text style={styles.gradeColVal}>{course.finalGrade ?? '-'}</Text>
                              <Text style={styles.gradeColLbl}>CK</Text>
                            </View>
                            <View style={styles.gradeColDivider} />
                            <View style={styles.gradeCol}>
                              <Text style={[styles.gradeColVal, { color: gradeColor, fontWeight: '800' }]}>
                                {course.totalGrade10 ?? '-'}
                              </Text>
                              <Text style={[styles.gradeColLbl, { color: gradeColor, fontWeight: '600' }]}>TK10</Text>
                            </View>
                            <View style={styles.gradeColDivider} />
                            <View style={styles.gradeCol}>
                              <Text style={[styles.gradeColVal, { color: gradeColor, fontWeight: '800' }]}>
                                {course.totalGrade4 != null ? Number(course.totalGrade4).toFixed(1) : '-'}
                              </Text>
                              <Text style={[styles.gradeColLbl, { color: gradeColor, fontWeight: '600' }]}>TK4</Text>
                            </View>
                          </View>
                        </>
                      )}
                    </View>
                  );
                })}
              </View>
            );
          });
        })()}
      </ScrollView>
      )}

      <RetakeSuggestionModal
        visible={retakeModalVisible}
        opportunities={retakeOpps}
        initialFilter={retakeModalFilter}
        focusCourseCode={retakeFocusCode}
        onClose={() => setRetakeModalVisible(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  loadingText: { marginTop: 12, color: Colors.textSecondary, fontSize: 14 },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 20, paddingTop: 16, paddingBottom: 16,
    backgroundColor: Colors.surface,
    borderBottomWidth: 1, borderBottomColor: Colors.borderLight,
  },
  headerTitle: { fontSize: 26, fontWeight: '800', color: Colors.textPrimary },
  headerSubtitle: { fontSize: 13, color: Colors.textSecondary, marginTop: 2 },
  syncBtn: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: Colors.primary,
    alignItems: 'center', justifyContent: 'center',
    elevation: 3, shadowColor: Colors.primary, shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3, shadowRadius: 4,
  },
  topBar: {
    backgroundColor: Colors.surface,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: Colors.borderLight,
  },
  // Segment Control
  segmentWrap: {
    flexDirection: 'row', backgroundColor: Colors.background,
    borderRadius: 12, padding: 4,
    borderWidth: 1, borderColor: Colors.borderLight,
  },
  segmentBtn: {
    flex: 1, paddingVertical: 10, alignItems: 'center', borderRadius: 12,
    flexDirection: 'row', justifyContent: 'center', gap: 4,
  },
  segmentBtnActive: {
    backgroundColor: Colors.primary, elevation: 2,
    shadowColor: Colors.primary, shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3, shadowRadius: 4,
  },
  segmentText: { fontSize: 12, fontWeight: '700', color: Colors.textSecondary },
  segmentTextActive: { color: Colors.textOnPrimary },
  segmentBadge: {
    backgroundColor: '#dc2626',
    borderRadius: 9,
    minWidth: 17,
    height: 17,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBadgeText: { fontSize: 10, fontWeight: '800', color: '#fff' },
  // GPA Card
  gpaCard: {
    backgroundColor: Colors.surface, margin: 16, borderRadius: 20, padding: 18,
    elevation: 4, shadowColor: Colors.shadowColor, shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.08, shadowRadius: 12,
  },
  gpaTopRow: {
    flexDirection: 'row', alignItems: 'center',
  },
  gpaCircleWrap: { alignItems: 'center', marginRight: 16 },
  gpaCircleOuter: {
    width: 90, height: 90, borderRadius: 45, borderWidth: 5,
    alignItems: 'center', justifyContent: 'center',
  },
  gpaCircleInner: {
    width: 72, height: 72, borderRadius: 36, borderWidth: 2.5,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.surfaceElevated,
  },
  gpaValue: { fontSize: 20, fontWeight: '900' },
  gpaScale: { fontSize: 10, color: Colors.textMuted, marginTop: -2 },
  gpaStatusText: { fontSize: 12, fontWeight: '700', marginTop: 6 },
  gpa10SubText: { fontSize: 10, color: Colors.textSecondary, marginTop: 2, fontWeight: '600' },
  
  // Stats 2x2 Grid
  gpaStatsGrid: { flex: 1, gap: 8 },
  statGridRow: { flexDirection: 'row', gap: 8 },
  gpaStatItem: {
    flex: 1, backgroundColor: Colors.background, borderRadius: 12, padding: 8,
    flexDirection: 'row', alignItems: 'center', gap: 6,
  },
  statIconBadge: {
    width: 26, height: 26, borderRadius: 8, backgroundColor: Colors.primary + '15',
    alignItems: 'center', justifyContent: 'center',
  },
  gpaStatValue: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
  gpaStatLabel: { fontSize: 10, color: Colors.textMuted, marginTop: 1 },

  // GPA Card Divider & Graduation Progress
  gpaCardDivider: { height: 1, backgroundColor: Colors.borderLight, marginVertical: 14 },
  progressSection: { width: '100%' },
  progressHeader: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8,
  },
  progressHeaderLeft: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  progressTitle: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
  progressPercentBadge: {
    backgroundColor: Colors.primary + '15', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10,
  },
  progressPercentText: { fontSize: 12, fontWeight: '800', color: Colors.primary },
  progressBarTrack: {
    height: 8, borderRadius: 4, backgroundColor: Colors.borderLight, overflow: 'hidden', marginBottom: 6,
  },
  progressBarFill: {
    height: '100%', borderRadius: 4, backgroundColor: Colors.primary,
  },
  progressFooter: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap',
  },
  progressFooterText: { fontSize: 11, color: Colors.textSecondary },
  progressFailedText: { fontSize: 11, color: Colors.gradeF, fontWeight: '600' },

  // Semester Group
  semesterGroup: { marginTop: 4 },
  semesterHeader: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    backgroundColor: Colors.surface, paddingHorizontal: 16, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: Colors.borderLight,
  },
  semesterHeaderLeft: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  semesterName: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
  semesterSubDesc: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
  semesterHeaderRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  semGpaBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  semGpaText: { fontSize: 11, fontWeight: '700' },
  
  // Semester Summary Strip
  semSummaryStrip: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.surfaceElevated,
    marginHorizontal: 16, marginTop: 6, marginBottom: 4, borderRadius: 10,
    paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: Colors.borderLight,
  },
  semSummaryCol: { flex: 1, alignItems: 'center' },
  semSummaryVal: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary },
  semSummaryLbl: { fontSize: 10, color: Colors.textMuted, marginTop: 1 },
  semSummaryDivider: { width: 1, height: 20, backgroundColor: Colors.borderLight },

  // Grade Card
  gradeCard: {
    backgroundColor: Colors.surface, marginHorizontal: 16, marginVertical: 4,
    borderRadius: 14, padding: 14, borderWidth: 1, borderColor: Colors.borderLight,
  },
  gradeCardFailed: {
    borderColor: Colors.gradeF + '40', backgroundColor: '#FFFDFD',
  },
  gradeCardHeader: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8,
  },
  gradeCourseName: { fontSize: 14, fontWeight: '600', color: Colors.textPrimary, lineHeight: 19 },
  courseMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  courseCodeText: { fontSize: 11, color: Colors.textMuted, fontWeight: '500' },
  creditsPill: { backgroundColor: Colors.primaryBg, paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 6 },
  creditsPillText: { fontSize: 10, fontWeight: '700', color: Colors.primary },
  letterBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, minWidth: 36, alignItems: 'center' },
  letterText: { fontSize: 13, fontWeight: '800' },
  failedNotice: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: Colors.gradeF + '10', paddingHorizontal: 8, paddingVertical: 4,
    borderRadius: 6, marginBottom: 8,
  },
  failedNoticeText: { fontSize: 10, color: Colors.gradeF, fontWeight: '600', flex: 1 },
  gradeGrid: { flexDirection: 'row', alignItems: 'center' },
  gradeCol: { flex: 1, alignItems: 'center' },
  gradeColVal: { fontSize: 14, fontWeight: '600', color: Colors.textPrimary },
  gradeColLbl: { fontSize: 10, color: Colors.textMuted, marginTop: 2 },
  gradeColDivider: { width: 1, height: 24, backgroundColor: Colors.borderLight },

  // Filter Section
  filterSection: {
    marginHorizontal: 16, marginBottom: 12, padding: 10,
    backgroundColor: Colors.surface, borderRadius: 14,
    borderWidth: 1, borderColor: Colors.borderLight,
  },
  filterScroll: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  filterLabel: { fontSize: 12, fontWeight: '700', color: Colors.textSecondary, marginRight: 4 },
  filterChip: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16,
    backgroundColor: Colors.background, borderWidth: 1, borderColor: Colors.borderLight,
  },
  filterChipActive: {
    backgroundColor: Colors.primary, borderColor: Colors.primary,
  },
  filterChipText: { fontSize: 11, fontWeight: '700', color: Colors.textSecondary },
  filterChipTextActive: { color: Colors.textOnPrimary },
  
  // Empty
  emptyWrap: { alignItems: 'center', paddingTop: 60, paddingBottom: 40 },
  emptyText: { fontSize: 14, color: Colors.textMuted, marginTop: 12 },
  emptySubText: { fontSize: 12, color: Colors.textMuted, marginTop: 4 },

  // Graduation Standard Cards (2-tier layout, anti-overlap)
  standardCard: {
    backgroundColor: Colors.background,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  standardCardPassed: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
  },
  standardCardPending: {
    backgroundColor: '#FFFBEB',
    borderColor: '#FDE68A',
  },
  standardCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  standardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 6,
  },
  standardBadgeLabel: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  standardStatusPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    flexShrink: 0,
  },
  standardBadgeStatus: {
    fontSize: 11,
    fontWeight: '800',
  },
  standardDetailText: {
    fontSize: 11.5,
    color: Colors.textSecondary,
    marginTop: 5,
    lineHeight: 16,
    fontWeight: '500',
  },
  standardCourseChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 7,
  },
  standardCourseChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  standardCourseChipMet: {
    backgroundColor: '#DCFCE7',
    borderColor: '#86EFAC',
  },
  standardCourseChipFailed: {
    backgroundColor: '#FEE2E2',
    borderColor: '#FCA5A5',
  },
  standardCourseChipUnstudied: {
    backgroundColor: '#F1F5F9',
    borderColor: '#CBD5E1',
  },
  standardCourseChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
});
