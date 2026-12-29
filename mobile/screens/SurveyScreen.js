import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  getMyPendingSurveys,
  getSurveyCampaignForm,
  submitSurveyForm,
} from '../services/api';
import { Colors } from '../theme/colors';

const ENFORCEMENT_LABELS = {
  lock_course_grade: { label: 'Bắt buộc để xem điểm học phần', color: '#b91c1c', bg: '#fee2e2' },
  lock_onestop: { label: 'Bắt buộc trước khi gửi Một cửa', color: '#9a3412', bg: '#ffedd5' },
  lock_teaching_payment: { label: 'Hoàn thành để xem giờ giảng', color: '#6d28d9', bg: '#ede9fe' },
  soft_nudge: { label: 'Khuyến khích tham gia', color: '#0369a1', bg: '#e0f2fe' },
  none: { label: 'Tự nguyện', color: '#475569', bg: '#f1f5f9' },
};

export default function SurveyScreen({ user, onBack, onSurveyCompleted, embedded = false }) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData] = useState(null);

  // Active form modal state
  const [activeTask, setActiveTask] = useState(null); // { campaign, target, questions }
  const [formLoading, setFormLoading] = useState(false);
  const [answers, setAnswers] = useState({}); // { [questionId]: { value, score, textValue, values } }
  const [openFeedback, setOpenFeedback] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const startedAtRef = useRef(null);

  const loadSurveys = useCallback(async () => {
    try {
      const res = await getMyPendingSurveys();
      if (res.success) {
        setData(res.data);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadSurveys();
  }, [loadSurveys]);

  const onRefresh = () => {
    setRefreshing(true);
    loadSurveys();
  };

  const handleOpenTarget = async (campaign, target) => {
    if (target.completed) {
      Alert.alert('Đã hoàn thành', 'Bạn đã hoàn thành phiếu khảo sát này trước đó.');
      return;
    }
    setFormLoading(true);
    try {
      const res = await getSurveyCampaignForm(campaign.id);
      if (!res.success || !res.data) {
        Alert.alert('Lỗi', res.message || 'Không thể tải bộ câu hỏi khảo sát.');
        return;
      }
      setAnswers({});
      setOpenFeedback('');
      startedAtRef.current = Date.now();
      setActiveTask({
        campaign: res.data.campaign || campaign,
        target,
        questions: res.data.questions || [],
      });
    } finally {
      setFormLoading(false);
    }
  };

  const setSingleAnswer = (questionId, opt) => {
    setAnswers((prev) => ({
      ...prev,
      [questionId]: {
        questionId,
        value: String(opt.value),
        score: opt.score != null ? Number(opt.score) : null,
      },
    }));
  };

  const toggleMultiAnswer = (questionId, opt) => {
    setAnswers((prev) => {
      const cur = prev[questionId]?.values || [];
      const val = String(opt.value);
      const exists = cur.includes(val);
      const next = exists ? cur.filter((x) => x !== val) : [...cur, val];
      return {
        ...prev,
        [questionId]: {
          questionId,
          value: next.join(','),
          values: next,
        },
      };
    });
  };

  const setTextAnswer = (questionId, textValue) => {
    setAnswers((prev) => ({
      ...prev,
      [questionId]: {
        ...(prev[questionId] || {}),
        questionId,
        textValue,
      },
    }));
  };

  const handleSubmitForm = async () => {
    if (!activeTask) return;
    const { campaign, target, questions } = activeTask;

    const missing = questions.filter((q) => {
      if (!q.isRequired) return false;
      const a = answers[q.id];
      if (!a) return true;
      if (q.questionType === 'text') return !String(a.textValue || '').trim();
      if (q.questionType === 'multi_choice') return !Array.isArray(a.values) || a.values.length === 0;
      return !String(a.value || '').trim();
    });

    if (missing.length > 0) {
      Alert.alert(
        'Chưa hoàn thành đủ câu hỏi',
        `Còn ${missing.length} câu bắt buộc chưa trả lời (ví dụ: ${missing[0].questionCode || 'Câu 1'}).`
      );
      return;
    }

    const durationSeconds = startedAtRef.current
      ? Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000))
      : null;

    setSubmitting(true);
    try {
      const payload = {
        targetKey: target.targetKey,
        targetType: target.targetType,
        targetName: target.targetName,
        targetMeta: target.metaJson || null,
        tuafMonId: target.tuafMonId || null,
        answers: Object.values(answers),
        openFeedback: openFeedback.trim(),
        durationSeconds,
      };
      const res = await submitSurveyForm(campaign.id, payload);
      if (!res.success) {
        Alert.alert('Không thể gửi phiếu', res.message || 'Vui lòng thử lại.');
        return;
      }
      setActiveTask(null);
      await loadSurveys();
      if (typeof onSurveyCompleted === 'function') {
        onSurveyCompleted(res.data);
      }
      Alert.alert('Cảm ơn bạn!', res.message || 'Đã gửi phiếu khảo sát thành công.');
    } finally {
      setSubmitting(false);
    }
  };

  const profile = data?.profile;
  const campaigns = data?.campaigns || [];
  const totalPending = data?.totalPendingCount || 0;
  const totalCompleted = data?.totalCompletedCount || 0;

  const profileLabel =
    profile?.role === 'student'
      ? profile?.educationLevel === 'postgraduate'
        ? `Sau đại học (${profile?.heName || 'Thạc sĩ/NCS'})`
        : `Hệ Đại học (${profile?.heName || 'Chính quy'})`
      : profile?.isGiangVien === false
      ? 'Cán bộ quản lý / Chuyên viên / NV'
      : 'Giảng viên';

  const answeredCount = activeTask
    ? activeTask.questions.filter((q) => {
        const a = answers[q.id];
        if (!a) return false;
        if (q.questionType === 'text') return Boolean(String(a.textValue || '').trim());
        if (q.questionType === 'multi_choice') return Array.isArray(a.values) && a.values.length > 0;
        return Boolean(String(a.value || '').trim());
      }).length
    : 0;
  const totalQuestions = activeTask?.questions?.length || 0;

  const hasTextQuestions = (activeTask?.questions || []).some((q) => q.questionType === 'text');
  const RootContainer = embedded ? View : SafeAreaView;
  const rootProps = embedded ? { style: styles.container } : { style: styles.container, edges: ['top'] };

  if (activeTask) {
    return (
      <RootContainer {...rootProps}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => setActiveTask(null)} style={styles.backBtn}>
            <Ionicons name="arrow-back" size={22} color={Colors.textPrimary} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {activeTask?.target?.targetName || 'Phiếu khảo sát'}
            </Text>
            <Text style={styles.headerSub} numberOfLines={1}>
              Đã trả lời {answeredCount}/{totalQuestions} câu
            </Text>
          </View>
        </View>

        {/* PROGRESS BAR */}
        <View style={styles.progressTrack}>
          <View
            style={[
              styles.progressFill,
              { width: `${totalQuestions > 0 ? Math.round((answeredCount / totalQuestions) * 100) : 0}%` },
            ]}
          />
        </View>

        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: 16, paddingBottom: 24 }}
            keyboardShouldPersistTaps="handled"
          >
            {activeTask?.campaign?.description ? (
              <View style={styles.descBox}>
                <Text style={styles.descText}>{activeTask.campaign.description}</Text>
              </View>
            ) : null}

            {(activeTask?.questions || []).map((q, idx) => {
              const prevSec = idx > 0 ? activeTask.questions[idx - 1].sectionTitle : null;
              const showSection = q.sectionTitle && q.sectionTitle !== prevSec;
              const currentAns = answers[q.id];
              const options = Array.isArray(q.optionsJson) && q.optionsJson.length > 0
                ? q.optionsJson
                : [
                    { value: '1', label: '1', score: 1 },
                    { value: '2', label: '2', score: 2 },
                    { value: '3', label: '3', score: 3 },
                    { value: '4', label: '4', score: 4 },
                    { value: '5', label: '5', score: 5 },
                  ];

              return (
                <View key={q.id || idx}>
                  {showSection && (
                    <Text style={styles.sectionHeading}>{q.sectionTitle}</Text>
                  )}
                  <View style={styles.questionCard}>
                    <Text style={styles.questionText}>
                      <Text style={{ color: Colors.primary, fontWeight: '800' }}>
                        {q.questionCode ? `${q.questionCode}. ` : `${idx + 1}. `}
                      </Text>
                      {q.questionText}
                      {q.isRequired ? <Text style={{ color: '#dc2626' }}> *</Text> : null}
                    </Text>

                    {q.questionType === 'text' ? (
                      <TextInput
                        style={styles.textArea}
                        multiline
                        placeholder="Nhập ý kiến của bạn..."
                        placeholderTextColor={Colors.textMuted}
                        value={currentAns?.textValue || ''}
                        onChangeText={(txt) => setTextAnswer(q.id, txt)}
                      />
                    ) : q.questionType === 'likert_5' || q.questionType === 'rating_5' ? (
                      <View>
                        <View style={styles.likertRow}>
                          {options.map((opt) => {
                            const selected = String(currentAns?.value || '') === String(opt.value);
                            return (
                              <TouchableOpacity
                                key={opt.value}
                                style={[styles.likertPill, selected && styles.likertPillSelected]}
                                onPress={() => setSingleAnswer(q.id, opt)}
                              >
                                <Text style={[styles.likertNum, selected && styles.likertNumSelected]}>
                                  {opt.score != null ? opt.score : opt.value}
                                </Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                        <View style={styles.likertLegendRow}>
                          <Text style={styles.likertLegend} numberOfLines={1}>
                            1: {options[0]?.label || 'Rất không đồng ý'}
                          </Text>
                          <Text style={styles.likertLegend} numberOfLines={1}>
                            5: {options[options.length - 1]?.label || 'Rất đồng ý'}
                          </Text>
                        </View>
                        {currentAns?.value ? (
                          <Text style={styles.selectedHint}>
                            Đã chọn: {options.find((o) => String(o.value) === String(currentAns.value))?.label || currentAns.value}
                          </Text>
                        ) : null}
                      </View>
                    ) : (
                      <View style={{ gap: 6, marginTop: 8 }}>
                        {options.map((opt) => {
                          const isMulti = q.questionType === 'multi_choice';
                          const selected = isMulti
                            ? (currentAns?.values || []).includes(String(opt.value))
                            : String(currentAns?.value || '') === String(opt.value);
                          return (
                            <TouchableOpacity
                              key={opt.value}
                              style={[styles.choiceOption, selected && styles.choiceOptionSelected]}
                              onPress={() =>
                                isMulti ? toggleMultiAnswer(q.id, opt) : setSingleAnswer(q.id, opt)
                              }
                            >
                              <Ionicons
                                name={
                                  isMulti
                                    ? selected
                                      ? 'checkbox'
                                      : 'square-outline'
                                    : selected
                                    ? 'radio-button-on'
                                    : 'radio-button-off'
                                }
                                size={18}
                                color={selected ? Colors.primary : Colors.textMuted}
                              />
                              <Text style={[styles.choiceText, selected && { color: Colors.primary, fontWeight: '700' }]}>
                                {opt.label}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}
                  </View>
                </View>
              );
            })}

            {/* OPEN FEEDBACK — chỉ hiển thị khi mẫu phiếu chưa có câu hỏi tự luận */}
            {!hasTextQuestions && (
              <View style={styles.questionCard}>
                <Text style={styles.questionText}>Ý kiến đóng góp thêm (không bắt buộc)</Text>
                <TextInput
                  style={styles.textArea}
                  multiline
                  placeholder="Nhập ý kiến đóng góp..."
                  placeholderTextColor={Colors.textMuted}
                  value={openFeedback}
                  onChangeText={setOpenFeedback}
                />
              </View>
            )}
          </ScrollView>

          <View style={[styles.submitBar, { paddingBottom: embedded ? 14 : Math.max(insets.bottom, 14) }]}>
            <TouchableOpacity
              style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
              disabled={submitting}
              onPress={handleSubmitForm}
            >
              <Ionicons name="send" size={16} color="#fff" />
              <Text style={styles.submitBtnText}>
                {submitting ? 'Đang gửi...' : 'Gửi Phiếu Khảo Sát'}
              </Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </RootContainer>
    );
  }

  return (
    <RootContainer {...rootProps}>
      {/* HEADER — chỉ hiển thị khi đứng độc lập (không lồng trong tab Điểm Số) */}
      {!embedded && (
        <View style={styles.header}>
          {onBack ? (
            <TouchableOpacity onPress={onBack} style={styles.backBtn}>
              <Ionicons name="arrow-back" size={22} color={Colors.textPrimary} />
            </TouchableOpacity>
          ) : null}
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>Khảo Sát</Text>
          </View>
          {totalPending > 0 && (
            <View style={styles.pendingPill}>
              <Text style={styles.pendingPillText}>{totalPending} chưa làm</Text>
            </View>
          )}
        </View>
      )}

      {/* PRIVACY NOTE */}
      <View style={styles.privacyBanner}>
        <Ionicons name="shield-checkmark" size={16} color="#15803d" />
        <Text style={styles.privacyText}>
          Thông tin người đánh giá được bảo mật, tách biệt với nội dung phiếu.
        </Text>
      </View>

      {loading ? (
        <View style={styles.centerWrap}>
          <ActivityIndicator size="large" color={Colors.primary} />
          <Text style={styles.loadingText}>Đang tải các đợt khảo sát phù hợp hệ đào tạo...</Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} />}
        >
          {/* SUMMARY BAR */}
          <View style={styles.summaryRow}>
            <View style={styles.summaryBox}>
              <Text style={[styles.summaryVal, { color: totalPending > 0 ? '#dc2626' : '#15803d' }]}>
                {totalPending}
              </Text>
              <Text style={styles.summaryLbl}>Phiếu cần làm</Text>
            </View>
            <View style={styles.summaryBox}>
              <Text style={[styles.summaryVal, { color: '#15803d' }]}>{totalCompleted}</Text>
              <Text style={styles.summaryLbl}>Đã hoàn thành</Text>
            </View>
            <View style={styles.summaryBox}>
              <Text style={[styles.summaryVal, { color: Colors.primary }]}>{campaigns.length}</Text>
              <Text style={styles.summaryLbl}>Đợt đang mở</Text>
            </View>
          </View>

          {campaigns.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Ionicons name="checkmark-done-circle-outline" size={60} color="#16a34a" />
              <Text style={styles.emptyTitle}>Hiện chưa có đợt khảo sát nào đang mở</Text>
              <Text style={styles.emptySub}>
                Các đợt khảo sát phù hợp với đối tượng ({profileLabel}) sẽ tự động hiển thị tại đây khi Nhà trường mở đợt đánh giá.
              </Text>
            </View>
          ) : (
            campaigns.map((camp) => {
              const enf = ENFORCEMENT_LABELS[camp.enforcementMode] || ENFORCEMENT_LABELS.soft_nudge;
              const deadlineStr = camp.endAt ? new Date(camp.endAt).toLocaleDateString('vi-VN') : '';
              return (
                <View key={camp.id} style={styles.campaignCard}>
                  <View style={styles.campaignHeader}>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                        <View style={[styles.badge, { backgroundColor: enf.bg }]}>
                          <Text style={[styles.badgeText, { color: enf.color }]}>{enf.label}</Text>
                        </View>
                        {deadlineStr ? (
                          <View style={[styles.badge, { backgroundColor: '#f1f5f9' }]}>
                            <Text style={[styles.badgeText, { color: '#475569' }]}>Hạn: {deadlineStr}</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.campaignTitle}>{camp.title}</Text>
                      <Text style={styles.campaignProgress}>
                        Tiến độ: {camp.completedCount}/{camp.totalTargets} phiếu đã hoàn thành
                      </Text>
                    </View>
                  </View>

                  {(camp.targets || []).map((t) => (
                    <TouchableOpacity
                      key={t.targetKey}
                      style={[styles.targetRow, t.completed && styles.targetRowDone]}
                      onPress={() => handleOpenTarget(camp, t)}
                      activeOpacity={0.75}
                    >
                      <View style={{ flex: 1, paddingRight: 10 }}>
                        <Text style={styles.targetName}>{t.targetName}</Text>
                        {t.targetSubTitle ? (
                          <Text style={styles.targetSub}>{t.targetSubTitle}</Text>
                        ) : null}
                      </View>
                      {t.completed ? (
                        <View style={styles.doneTag}>
                          <Ionicons name="checkmark-circle" size={16} color="#15803d" />
                          <Text style={styles.doneTagText}>
                            {t.completedSource === 'tuaf_web' ? 'Đã làm (Web)' : 'Đã xong'}
                          </Text>
                        </View>
                      ) : (
                        <View style={styles.startBtn}>
                          <Text style={styles.startBtnText}>Đánh giá</Text>
                          <Ionicons name="chevron-forward" size={14} color="#fff" />
                        </View>
                      )}
                    </TouchableOpacity>
                  ))}
                </View>
              );
            })
          )}
        </ScrollView>
      )}

      {/* LOADING OVERLAY WHEN OPENING FORM */}
      {formLoading && (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator size="large" color="#fff" />
          <Text style={{ color: '#fff', marginTop: 8, fontWeight: '700' }}>Đang tải câu hỏi...</Text>
        </View>
      )}
    </RootContainer>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: Colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: Colors.borderLight,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 18, fontWeight: '800', color: Colors.textPrimary },
  headerSub: { fontSize: 12, color: Colors.textSecondary, marginTop: 2 },
  pendingPill: {
    backgroundColor: '#fee2e2',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
  },
  pendingPillText: { fontSize: 11, fontWeight: '800', color: '#b91c1c' },
  privacyBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#f0fdf4',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#bbf7d0',
  },
  privacyText: { flex: 1, fontSize: 11, color: '#166534', lineHeight: 16 },
  centerWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 },
  loadingText: { marginTop: 10, fontSize: 13, color: Colors.textSecondary },
  summaryRow: {
    flexDirection: 'row',
    backgroundColor: Colors.surface,
    borderRadius: 14,
    padding: 12,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  summaryBox: { flex: 1, alignItems: 'center' },
  summaryVal: { fontSize: 20, fontWeight: '800' },
  summaryLbl: { fontSize: 11, color: Colors.textMuted, marginTop: 2, fontWeight: '600' },
  emptyWrap: { alignItems: 'center', paddingTop: 50, paddingHorizontal: 24 },
  emptyTitle: { fontSize: 16, fontWeight: '800', color: Colors.textPrimary, marginTop: 12, textAlign: 'center' },
  emptySub: { fontSize: 12, color: Colors.textSecondary, marginTop: 6, textAlign: 'center', lineHeight: 18 },
  campaignCard: {
    backgroundColor: Colors.surface,
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  campaignHeader: { marginBottom: 10 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  badgeText: { fontSize: 10, fontWeight: '800' },
  campaignTitle: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary, lineHeight: 20 },
  campaignProgress: { fontSize: 12, color: Colors.textSecondary, marginTop: 4 },
  targetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginTop: 8,
  },
  targetRowDone: { backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' },
  targetName: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
  targetSub: { fontSize: 11, color: Colors.textSecondary, marginTop: 2 },
  doneTag: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  doneTagText: { fontSize: 11, fontWeight: '700', color: '#15803d' },
  startBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
  },
  startBtnText: { fontSize: 12, fontWeight: '800', color: '#fff' },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: { height: 4, backgroundColor: '#e2e8f0', width: '100%' },
  progressFill: { height: 4, backgroundColor: Colors.primary },
  descBox: {
    backgroundColor: '#eff6ff',
    padding: 12,
    borderRadius: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  descText: { fontSize: 12, color: '#1e3a8a', lineHeight: 18 },
  sectionHeading: {
    fontSize: 13,
    fontWeight: '800',
    color: Colors.primary,
    marginTop: 12,
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  questionCard: {
    backgroundColor: Colors.surface,
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  questionText: { fontSize: 14, fontWeight: '600', color: Colors.textPrimary, lineHeight: 20 },
  likertRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 12 },
  likertPill: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  likertPillSelected: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  likertNum: { fontSize: 16, fontWeight: '800', color: Colors.textPrimary },
  likertNumSelected: { color: '#fff' },
  likertLegendRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6, gap: 8 },
  likertLegend: { fontSize: 10, color: Colors.textMuted, flex: 1 },
  selectedHint: { fontSize: 11, color: Colors.primary, fontWeight: '700', marginTop: 6 },
  choiceOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  choiceOptionSelected: { backgroundColor: Colors.primary + '12', borderColor: Colors.primary },
  choiceText: { flex: 1, fontSize: 13, color: Colors.textPrimary },
  textArea: {
    marginTop: 10,
    borderWidth: 1,
    borderColor: Colors.borderLight,
    borderRadius: 10,
    padding: 10,
    minHeight: 74,
    textAlignVertical: 'top',
    fontSize: 13,
    color: Colors.textPrimary,
    backgroundColor: '#f8fafc',
  },
  submitBar: {
    backgroundColor: Colors.surface,
    paddingHorizontal: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: Colors.borderLight,
  },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.primary,
    paddingVertical: 14,
    borderRadius: 12,
  },
  submitBtnText: { fontSize: 15, fontWeight: '800', color: '#fff' },
});
