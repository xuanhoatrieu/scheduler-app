import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '../theme/colors';

const formatViDate = (iso) => {
  if (!iso || typeof iso !== 'string') return '';
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
};

const TYPE_STYLE = {
  retake_f: { bg: '#FEF2F2', border: '#FECACA', badgeBg: '#DC2626', badgeTxt: '#FFFFFF', label: 'Học lại (F)' },
  retake_standard: { bg: '#FFF7ED', border: '#FED7AA', badgeBg: '#EA580C', badgeTxt: '#FFFFFF', label: 'CĐR cần ≥ C' },
  improve_d: { bg: '#EFF6FF', border: '#BFDBFE', badgeBg: '#2563EB', badgeTxt: '#FFFFFF', label: 'Cải thiện (D/D+)' },
  improve_c: { bg: '#F8FAFC', border: '#CBD5E1', badgeBg: '#475569', badgeTxt: '#FFFFFF', label: 'Cải thiện (C)' },
};

/**
 * Modal gợi ý các môn Điểm F / CĐR (< C) cần học lại và Điểm D/D+/C có thể học cải thiện
 * đang có lớp dự kiến mở ở kỳ tới (chỉ gợi ý — sinh viên đăng ký trên Cổng Đào tạo của Trường).
 */
export default function RetakeSuggestionModal({
  visible,
  opportunities = [],
  initialFilter = 'ALL', // 'ALL' | 'required' | 'improve_d' | 'improve_c'
  focusCourseCode = null,
  onClose,
}) {
  const [filter, setFilter] = useState(initialFilter);

  useEffect(() => {
    if (visible) {
      setFilter(initialFilter || 'ALL');
    }
  }, [visible, initialFilter, focusCourseCode]);

  const counts = useMemo(() => {
    const req = opportunities.filter((o) => o.category === 'required').length;
    const impD = opportunities.filter((o) => o.suggestionType === 'improve_d').length;
    const impC = opportunities.filter((o) => o.suggestionType === 'improve_c').length;
    return { total: opportunities.length, req, impD, impC };
  }, [opportunities]);

  const filteredList = useMemo(() => {
    let list = opportunities;
    if (filter === 'required') {
      list = list.filter((o) => o.category === 'required');
    } else if (filter === 'improve_d') {
      list = list.filter((o) => o.suggestionType === 'improve_d');
    } else if (filter === 'improve_c') {
      list = list.filter((o) => o.suggestionType === 'improve_c');
    }
    if (focusCourseCode) {
      const target = String(focusCourseCode).trim().toUpperCase();
      return [...list].sort((a, b) => {
        const aHit = String(a.courseCode || '').toUpperCase() === target ? 0 : 1;
        const bHit = String(b.courseCode || '').toUpperCase() === target ? 0 : 1;
        return aHit - bHit;
      });
    }
    return list;
  }, [opportunities, filter, focusCourseCode]);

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
              <Text style={styles.headerTitle}>Gợi ý Học lại &amp; Cải thiện</Text>
              <Text style={styles.headerSub}>
                Các học phần F, D, C sắp mở lớp
              </Text>
            </View>
          </View>

          {/* FILTER CHIPS */}
          <View style={styles.filterWrap}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterScroll}>
              {[
                { id: 'ALL', label: `Tất cả (${counts.total})` },
                { id: 'required', label: `Học lại F/CĐR (${counts.req})` },
                { id: 'improve_d', label: `Cải thiện D/D+ (${counts.impD})` },
                { id: 'improve_c', label: `Cải thiện C (${counts.impC})` },
              ]
                .filter((tab) => tab.id === 'ALL' || !tab.label.endsWith('(0)'))
                .map((tab) => {
                  const active = filter === tab.id;
                  return (
                    <TouchableOpacity
                      key={tab.id}
                      style={[styles.chip, active && styles.chipActive]}
                      onPress={() => setFilter(tab.id)}
                    >
                      <Text style={[styles.chipTxt, active && styles.chipTxtActive]}>
                        {tab.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
            </ScrollView>
          </View>

          {/* NOTICE BANNER */}
          <View style={styles.noticeBanner}>
            <Ionicons name="information-circle-outline" size={16} color="#0369a1" style={{ marginTop: 1 }} />
            <Text style={styles.noticeTxt}>
              Gợi ý các môn sắp mở lớp. Đăng ký chính thức tại <Text style={{ fontWeight: '700' }}>Cổng Đào tạo sinh viên</Text> khi mở ĐKHP.
            </Text>
          </View>

          <ScrollView contentContainerStyle={styles.listContent}>
            {filteredList.length === 0 ? (
              <View style={styles.emptyBox}>
                <Ionicons name="checkmark-done-circle-outline" size={40} color="#94a3b8" />
                <Text style={styles.emptyTxt}>Không có học phần nào thuộc nhóm này sắp mở lớp.</Text>
              </View>
            ) : (
              filteredList.map((item, idx) => {
                const st = TYPE_STYLE[item.suggestionType] || TYPE_STYLE.improve_c;
                const isFocused =
                  focusCourseCode &&
                  String(item.courseCode || '').toUpperCase() === String(focusCourseCode).toUpperCase();
                const termLabel = item.schoolYear
                  ? `HK${item.semester || ''} (${item.schoolYear})`
                  : 'Kỳ sắp tới';

                return (
                  <View
                    key={`${item.kyDangKy || 0}_${item.courseCode}_${idx}`}
                    style={[
                      styles.card,
                      { backgroundColor: st.bg, borderColor: isFocused ? Colors.primary : st.border },
                      isFocused && { borderWidth: 2 },
                    ]}
                  >
                    <View style={styles.cardTopRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.courseName}>
                          {item.courseName}
                        </Text>
                        <Text style={styles.courseCode}>
                          {item.courseCode}
                          {item.credits > 0 ? ` • ${item.credits} TC` : ''}
                          {' • '}Điểm hiện tại: <Text style={{ fontWeight: '800', color: '#0f172a' }}>{item.currentGrade || 'F'}</Text>
                        </Text>
                      </View>
                      <View style={[styles.typeBadge, { backgroundColor: st.badgeBg }]}>
                        <Text style={[styles.typeBadgeTxt, { color: st.badgeTxt }]}>
                          {st.label}
                        </Text>
                      </View>
                    </View>

                    {item.suggestionType === 'retake_standard' ? (
                      <Text style={styles.reasonTxt}>
                        {item.reasonLabel}
                      </Text>
                    ) : null}

                    <View style={styles.termBox}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Ionicons name="calendar-outline" size={14} color="#1e40af" />
                        <Text style={styles.termTitle}>
                          {termLabel} — {item.termTypeLabel || 'Đợt ĐKHP'}
                        </Text>
                      </View>

                      {item.isWishRound ? (
                        <Text style={styles.termMeta}>
                          Đợt đăng ký nguyện vọng ({formatViDate(item.startDate)} → {formatViDate(item.endDate)}). Đăng ký trên Cổng Đào tạo để Trường tổng hợp mở lớp.
                        </Text>
                      ) : (
                        <>
                          <Text style={styles.termMeta}>
                            Mở <Text style={{ fontWeight: '800', color: '#0f172a' }}>{item.openClassCount} lớp</Text>
                            {item.weekRange ? ` • ${item.weekRange}` : ''}
                            {item.startDate ? ` (từ ${formatViDate(item.startDate)})` : ''}
                            {item.availableSeats != null ? ` • Còn ${item.availableSeats} chỗ` : ''}
                          </Text>

                          {Array.isArray(item.classes) && item.classes.length > 0 && (
                            <View style={styles.classesWrap}>
                              {item.classes.slice(0, 4).map((cls, cIdx) => (
                                <View key={cls.idLopTc || cIdx} style={styles.classRow}>
                                  <Ionicons name="ellipse" size={6} color="#166534" style={{ marginTop: 5 }} />
                                  <View style={{ flex: 1 }}>
                                    <Text style={styles.className} numberOfLines={1}>
                                      {cls.className || `Lớp HP #${cIdx + 1}`}
                                    </Text>
                                    <Text style={styles.classMeta}>
                                      {cls.weekRange ? `${cls.weekRange}` : ''}
                                      {cls.startDate ? `${cls.weekRange ? ' • ' : ''}Từ ${formatViDate(cls.startDate)}` : ''}
                                      {cls.availableSeats != null && cls.maxStudents != null
                                        ? ` • Còn ${cls.availableSeats}/${cls.maxStudents} chỗ`
                                        : cls.availableSeats != null
                                        ? ` • Còn ${cls.availableSeats} chỗ`
                                        : ''}
                                    </Text>
                                  </View>
                                </View>
                              ))}
                              {item.openClassCount > item.classes.slice(0, 4).length && (
                                <Text style={styles.moreClassesTxt}>
                                  + {item.openClassCount - item.classes.slice(0, 4).length} lớp khác trên Cổng Đào tạo
                                </Text>
                              )}
                            </View>
                          )}
                        </>
                      )}
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>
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
  filterWrap: {
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    paddingVertical: 8,
  },
  filterScroll: { paddingHorizontal: 16, gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  chipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  chipTxt: { fontSize: 12, fontWeight: '700', color: '#475569' },
  chipTxtActive: { color: '#fff' },
  noticeBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 12,
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#e0f2fe',
    borderWidth: 1,
    borderColor: '#bae6fd',
  },
  noticeTxt: { flex: 1, fontSize: 11.5, color: '#0c4a6e', lineHeight: 16 },
  listContent: { padding: 16, paddingBottom: 32 },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 10,
  },
  emptyTxt: { fontSize: 13, color: '#64748b', textAlign: 'center' },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    marginBottom: 12,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  courseName: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  courseCode: { fontSize: 11.5, color: '#475569', marginTop: 2 },
  typeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  typeBadgeTxt: { fontSize: 10.5, fontWeight: '800' },
  reasonTxt: { fontSize: 12, fontWeight: '600', color: '#334155', marginTop: 6 },
  termBox: {
    marginTop: 8,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  termTitle: { fontSize: 12, fontWeight: '800', color: '#1e40af' },
  termMeta: { fontSize: 11.5, color: '#475569', marginTop: 4, lineHeight: 16 },
  classesWrap: {
    marginTop: 8,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    gap: 5,
  },
  classRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  className: { fontSize: 11.5, fontWeight: '700', color: '#0f172a' },
  classMeta: { fontSize: 11, color: '#64748b', marginTop: 1 },
  moreClassesTxt: { fontSize: 11, fontStyle: 'italic', color: '#64748b', marginTop: 2 },
});
