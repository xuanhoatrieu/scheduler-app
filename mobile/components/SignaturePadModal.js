import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';
import { saveMySignature } from '../services/api';
import { Colors } from '../theme/colors';

/**
 * Modal quản lý Chữ ký điện tử (vẽ tay trực tiếp trên màn hình cảm ứng HOẶC tải ảnh chữ ký lên).
 * Không cần thư viện native bên thứ 3 — hoạt động ổn định trên cả iOS và Android bằng WebView Canvas.
 */
export default function SignaturePadModal({
  visible,
  user,
  existingSignature = null,
  onClose,
  onSaved,
}) {
  const webViewRef = useRef(null);
  const [saving, setSaving] = useState(false);

  const canvasHtml = useMemo(() => {
    const ownerLabel = String(user?.fullName || user?.username || 'Người dùng TUAF')
      .replace(/[<>&"']/g, '');
    return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
  body { margin: 0; padding: 12px; background: #f8fafc; color: #0f172a; }
  .tabs { display: flex; gap: 8px; margin-bottom: 10px; }
  .tab { flex: 1; padding: 9px; border-radius: 10px; border: 1px solid #cbd5e1; background: #fff; font-weight: 700; font-size: 13px; color: #475569; cursor: pointer; }
  .tab.active { background: #166534; border-color: #166534; color: #fff; }
  .pad-wrap { background: #fff; border: 2px dashed #94a3b8; border-radius: 12px; overflow: hidden; position: relative; height: 220px; touch-action: none; }
  canvas { width: 100%; height: 100%; display: block; touch-action: none; }
  .hint { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; color: #94a3b8; font-size: 13px; font-weight: 600; }
  .upload-wrap { display: none; background: #fff; border: 2px dashed #94a3b8; border-radius: 12px; padding: 20px; text-align: center; min-height: 220px; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }
  .upload-wrap.show { display: flex; }
  .upload-preview { max-width: 100%; max-height: 130px; object-fit: contain; display: none; border-radius: 8px; border: 1px solid #e2e8f0; }
  .btn-row { display: flex; gap: 8px; margin-top: 12px; }
  .btn { flex: 1; padding: 11px; border-radius: 10px; border: none; font-weight: 800; font-size: 13px; cursor: pointer; }
  .btn-clear { background: #e2e8f0; color: #334155; }
  .btn-save { background: #166534; color: #fff; }
  .note { font-size: 11.5px; color: #475569; margin-top: 8px; text-align: center; }
</style>
</head>
<body>
  <div class="tabs">
    <button id="tabDraw" class="tab active" onclick="switchTab('draw')">✍️ Vẽ chữ ký tay</button>
    <button id="tabUpload" class="tab" onclick="switchTab('upload')">🖼️ Tải ảnh chữ ký</button>
  </div>

  <div id="drawBox" class="pad-wrap">
    <div id="hint" class="hint">Ký trực tiếp bằng tay vào khung này</div>
    <canvas id="sigCanvas"></canvas>
  </div>

  <div id="uploadBox" class="upload-wrap">
    <input id="fileInput" type="file" accept="image/png,image/jpeg" onchange="handleFile(event)" />
    <img id="uploadPreview" class="upload-preview" />
    <div style="font-size:12px;color:#64748b;">Chọn ảnh chụp chữ ký nền trắng rõ nét (PNG / JPG)</div>
  </div>

  <div class="btn-row">
    <button class="btn btn-clear" onclick="clearAll()">Xóa ký lại</button>
    <button class="btn btn-save" onclick="confirmSave()">Lưu chữ ký này</button>
  </div>
  <div class="note">Định danh gắn với tài khoản: <strong>${ownerLabel}</strong></div>

<script>
  let mode = 'draw';
  let hasDrawn = false;
  let uploadedDataUri = '';
  const canvas = document.getElementById('sigCanvas');
  const ctx = canvas.getContext('2d');
  const hint = document.getElementById('hint');

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(window.devicePixelRatio || 1, 2);
    canvas.width = rect.width * ratio;
    canvas.height = rect.height * ratio;
    ctx.scale(ratio, ratio);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = '#0f172a';
  }
  setTimeout(resizeCanvas, 50);

  let drawing = false;
  function getPos(e) {
    const rect = canvas.getBoundingClientRect();
    const touch = e.touches ? e.touches[0] : e;
    return { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
  }
  function startDraw(e) {
    e.preventDefault();
    drawing = true;
    hasDrawn = true;
    hint.style.display = 'none';
    const p = getPos(e);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  }
  function moveDraw(e) {
    if (!drawing) return;
    e.preventDefault();
    const p = getPos(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
  function endDraw() { drawing = false; }

  canvas.addEventListener('touchstart', startDraw, { passive: false });
  canvas.addEventListener('touchmove', moveDraw, { passive: false });
  canvas.addEventListener('touchend', endDraw);
  canvas.addEventListener('mousedown', startDraw);
  canvas.addEventListener('mousemove', moveDraw);
  canvas.addEventListener('mouseup', endDraw);

  function switchTab(m) {
    mode = m;
    document.getElementById('tabDraw').classList.toggle('active', m === 'draw');
    document.getElementById('tabUpload').classList.toggle('active', m === 'upload');
    document.getElementById('drawBox').style.display = m === 'draw' ? 'block' : 'none';
    document.getElementById('uploadBox').classList.toggle('show', m === 'upload');
  }

  function clearAll() {
    if (mode === 'draw') {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      hasDrawn = false;
      hint.style.display = 'flex';
    } else {
      uploadedDataUri = '';
      document.getElementById('fileInput').value = '';
      const img = document.getElementById('uploadPreview');
      img.style.display = 'none';
      img.src = '';
    }
  }

  function handleFile(ev) {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
      const imgObj = new Image();
      imgObj.onload = function() {
        const maxW = 500;
        const scale = Math.min(1, maxW / imgObj.width);
        const c = document.createElement('canvas');
        c.width = Math.round(imgObj.width * scale);
        c.height = Math.round(imgObj.height * scale);
        const cctx = c.getContext('2d');
        cctx.drawImage(imgObj, 0, 0, c.width, c.height);
        uploadedDataUri = c.toDataURL('image/png');
        const prev = document.getElementById('uploadPreview');
        prev.src = uploadedDataUri;
        prev.style.display = 'block';
      };
      imgObj.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  function confirmSave() {
    if (mode === 'draw') {
      if (!hasDrawn) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'error', message: 'Vui lòng vẽ chữ ký trước khi lưu!' }));
        return;
      }
      const dataUri = canvas.toDataURL('image/png');
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'signature', method: 'draw', dataUri }));
    } else {
      if (!uploadedDataUri) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'error', message: 'Vui lòng chọn ảnh chữ ký trước khi lưu!' }));
        return;
      }
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'signature', method: 'upload', dataUri: uploadedDataUri }));
    }
  }
</script>
</body>
</html>`;
  }, [user?.fullName, user?.username]);

  const handleWebMessage = async (event) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data || '{}');
      if (msg.type === 'error') {
        Alert.alert('Chưa có chữ ký', msg.message);
        return;
      }
      if (msg.type === 'signature' && msg.dataUri) {
        setSaving(true);
        const res = await saveMySignature(msg.dataUri, msg.method || 'draw');
        setSaving(false);
        if (!res.success) {
          Alert.alert('Lỗi lưu chữ ký', res.message || 'Không thể lưu chữ ký!');
          return;
        }
        Alert.alert('Thành công', res.message || 'Đã lưu chữ ký điện tử!');
        if (onSaved) onSaved(res.data);
        if (onClose) onClose();
      }
    } catch (_e) {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Chữ Ký Điện Tử Cá Nhân</Text>
              <Text style={styles.sub}>
                Lưu 1 lần — tự động gắn vào đơn Một cửa (không cần in &amp; scan lại)
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color="#475569" />
            </TouchableOpacity>
          </View>

          {existingSignature?.signatureDataUri ? (
            <View style={styles.existingBox}>
              <Text style={styles.existingLbl}>Chữ ký đang lưu hiện tại:</Text>
              <Image
                source={{ uri: existingSignature.signatureDataUri }}
                style={styles.existingImg}
                resizeMode="contain"
              />
            </View>
          ) : null}

          <View style={styles.webWrap}>
            {saving && (
              <View style={styles.savingOverlay}>
                <ActivityIndicator size="large" color={Colors.primary} />
                <Text style={styles.savingTxt}>Đang lưu chữ ký gắn định danh tài khoản...</Text>
              </View>
            )}
            <WebView
              ref={webViewRef}
              originWhitelist={['*']}
              source={{ html: canvasHtml }}
              onMessage={handleWebMessage}
              scrollEnabled={false}
              javaScriptEnabled
              style={{ flex: 1, backgroundColor: '#f8fafc' }}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.55)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 18,
    paddingBottom: 28,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  title: { fontSize: 17, fontWeight: '800', color: Colors.textPrimary },
  sub: { fontSize: 11.5, color: Colors.textSecondary, marginTop: 2 },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  existingBox: {
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#bbf7d0',
    borderRadius: 10,
    padding: 8,
    marginBottom: 10,
    alignItems: 'center',
  },
  existingLbl: { fontSize: 11, fontWeight: '700', color: '#166534', marginBottom: 4 },
  existingImg: { width: 180, height: 54 },
  webWrap: {
    height: 360,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  savingOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 10,
    backgroundColor: 'rgba(255,255,255,0.88)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  savingTxt: { fontSize: 13, fontWeight: '700', color: Colors.primary },
});
