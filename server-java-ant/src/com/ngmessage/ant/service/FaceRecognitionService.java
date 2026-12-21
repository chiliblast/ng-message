package com.ngmessage.ant.service;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtLoggingLevel;
import ai.onnxruntime.OrtSession;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ngmessage.ant.config.ServerConfig;
import com.ngmessage.ant.dto.BiometricMatchResult;
import com.ngmessage.ant.util.ImageUtils;

import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.File;
import java.nio.FloatBuffer;
import java.util.Collections;
import java.util.Map;

/**
 * 100% Offline Deep-Learning Face Recognition Engine powered by ONNX Runtime:
 *  1. UltraFace (version-RFB-320.onnx) detects & tightly crops the face region,
 *     removing room/camera background and rejecting frames without a clear face.
 *  2. OpenCV Zoo SFace (face_recognition_sface_2021dec_int8.onnx) extracts a
 *     128-dimensional L2-normalized facial identity embedding.
 *  3. Cosine similarity compares probe vs enrolled embedding against the
 *     configurable threshold (biometric.face.threshold in config/server.properties).
 */
public class FaceRecognitionService {

    private static final int DETECTOR_WIDTH = 320;
    private static final int DETECTOR_HEIGHT = 240;
    private static final float DETECTOR_CONFIDENCE_THRESHOLD = 0.60f;

    private static final int SFACE_SIZE = 112;
    private static final int TEMPLATE_VERSION_ONNX = 2;
    private static final String ENGINE_NAME = "ONNX Runtime + SFace Deep Face Matcher";

    private final ObjectMapper objectMapper = new ObjectMapper();
    private final double matchThreshold;

    private final OrtEnvironment ortEnv;
    private final OrtSession detectorSession;
    private final String detectorInputName;
    private final OrtSession recognizerSession;
    private final String recognizerInputName;

    public FaceRecognitionService(ServerConfig config) {
        this.matchThreshold = config.getFaceThreshold();

        File detectorFile = resolveModelFile(config.getFaceDetectorModelPath());
        File recognizerFile = resolveModelFile(config.getFaceModelPath());

        try {
            this.ortEnv = OrtEnvironment.getEnvironment(OrtLoggingLevel.ORT_LOGGING_LEVEL_ERROR);
            OrtSession.SessionOptions opts = new OrtSession.SessionOptions();
            opts.setSessionLogLevel(OrtLoggingLevel.ORT_LOGGING_LEVEL_ERROR);
            opts.setIntraOpNumThreads(Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors())));

            if (detectorFile != null && detectorFile.exists()) {
                this.detectorSession = ortEnv.createSession(detectorFile.getAbsolutePath(), opts);
                this.detectorInputName = detectorSession.getInputNames().iterator().next();
                System.out.println("✅ [FaceEngine] Loaded UltraFace detector: " + detectorFile.getAbsolutePath());
            } else {
                this.detectorSession = null;
                this.detectorInputName = null;
                System.err.println("⚠️ [FaceEngine] Face detector model not found at: " + config.getFaceDetectorModelPath()
                        + " (falling back to center face crop)");
            }

            if (recognizerFile == null || !recognizerFile.exists()) {
                throw new IllegalStateException("SFace ONNX recognition model not found at: " + config.getFaceModelPath());
            }
            this.recognizerSession = ortEnv.createSession(recognizerFile.getAbsolutePath(), opts);
            this.recognizerInputName = recognizerSession.getInputNames().iterator().next();
            System.out.println("✅ [FaceEngine] Loaded SFace ONNX model: " + recognizerFile.getAbsolutePath()
                    + " (threshold=" + matchThreshold + ")");
        } catch (Exception e) {
            throw new RuntimeException("Failed to initialize ONNX FaceRecognitionService: " + e.getMessage(), e);
        }
    }

    private File resolveModelFile(String configuredPath) {
        if (configuredPath == null || configuredPath.trim().isEmpty()) {
            return null;
        }
        File f = new File(configuredPath);
        if (f.exists()) return f;
        File parentRelative = new File("..", configuredPath);
        if (parentRelative.exists()) return parentRelative;
        return f;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class FaceTemplate {
        public int version = TEMPLATE_VERSION_ONNX;
        public String model = "sface-onnx";
        public int dimensions;
        public double[] features;

        public FaceTemplate() {}

        public FaceTemplate(double[] features) {
            this.version = TEMPLATE_VERSION_ONNX;
            this.model = "sface-onnx";
            this.dimensions = features.length;
            this.features = features;
        }
    }

    public String extractTemplateJson(String base64Image) {
        BufferedImage img = ImageUtils.base64ToBufferedImage(base64Image);
        double[] embedding = extractFeatureVector(img);
        try {
            return objectMapper.writeValueAsString(new FaceTemplate(embedding));
        } catch (Exception e) {
            throw new RuntimeException("Failed to serialize face template: " + e.getMessage(), e);
        }
    }

    public FaceTemplate deserializeCandidate(String storedCandidate) {
        if (storedCandidate == null || storedCandidate.trim().isEmpty()) {
            throw new IllegalArgumentException("Stored candidate face template is empty");
        }

        String candidate = storedCandidate.trim();

        if (candidate.startsWith("{") && candidate.contains("features")) {
            try {
                return objectMapper.readValue(candidate, FaceTemplate.class);
            } catch (Exception e) {
                System.err.println("⚠️ Could not parse candidate JSON face template: " + e.getMessage());
            }
        }

        BufferedImage img = ImageUtils.base64ToBufferedImage(candidate);
        double[] features = extractFeatureVector(img);
        return new FaceTemplate(features);
    }

    public BiometricMatchResult match(String probeBase64, String candidateTemplate) {
        try {
            FaceTemplate candidate = deserializeCandidate(candidateTemplate);

            if (candidate.version != TEMPLATE_VERSION_ONNX || candidate.features == null || candidate.features.length != 128) {
                System.err.println("⚠️ [FaceEngine] Incompatible legacy face template (version="
                        + candidate.version + ", dims=" + (candidate.features != null ? candidate.features.length : 0) + ")");
                return new BiometricMatchResult(
                        false,
                        "face",
                        0.0,
                        matchThreshold,
                        ENGINE_NAME,
                        "Stored face template is from an older format. Please re-register your face."
                );
            }

            BufferedImage probeImg = ImageUtils.base64ToBufferedImage(probeBase64);
            double[] probeFeatures = extractFeatureVector(probeImg);

            double similarity = computeCosineSimilarity(probeFeatures, candidate.features);
            boolean isMatch = similarity >= matchThreshold;

            System.out.printf("👤 [FaceEngine ONNX] Cosine Similarity: %.4f (Threshold: %.2f). Result: %s%n",
                    similarity, matchThreshold, isMatch ? "MATCH SUCCESSFUL ✅" : "MATCH FAILED ❌");

            return new BiometricMatchResult(
                    isMatch,
                    "face",
                    similarity,
                    matchThreshold,
                    ENGINE_NAME,
                    isMatch ? "Face embedding matched enrolled user."
                            : "Face did not match enrolled user (similarity below threshold)."
            );

        } catch (Exception e) {
            System.err.println("❌ [FaceEngine ONNX] Facial recognition error: " + e.getMessage());
            return new BiometricMatchResult(
                    false,
                    "face",
                    0.0,
                    matchThreshold,
                    ENGINE_NAME,
                    "Face matching failed: " + e.getMessage()
            );
        }
    }

    /**
     * Detects & crops the face using UltraFace, then extracts a 128D L2-normalized
     * embedding using SFace ONNX.
     */
    public double[] extractFeatureVector(BufferedImage rawImage) {
        if (rawImage == null) {
            throw new IllegalArgumentException("Input face image is null");
        }

        BufferedImage faceCrop = detectAndCropFace(rawImage);
        return runSFaceEmbedding(faceCrop);
    }

    /**
     * Runs UltraFace (version-RFB-320.onnx) to locate the highest-confidence face
     * and returns a square-padded crop tightly focused on the face.
     */
    private BufferedImage detectAndCropFace(BufferedImage src) {
        if (detectorSession == null) {
            return centerSquareCrop(src);
        }

        BufferedImage resized = resizeImage(src, DETECTOR_WIDTH, DETECTOR_HEIGHT);
        float[] chw = new float[3 * DETECTOR_HEIGHT * DETECTOR_WIDTH];
        int planeSize = DETECTOR_HEIGHT * DETECTOR_WIDTH;

        for (int y = 0; y < DETECTOR_HEIGHT; y++) {
            for (int x = 0; x < DETECTOR_WIDTH; x++) {
                int rgb = resized.getRGB(x, y);
                int r = (rgb >> 16) & 0xFF;
                int g = (rgb >> 8) & 0xFF;
                int b = rgb & 0xFF;
                int idx = y * DETECTOR_WIDTH + x;
                chw[idx] = (r - 127.0f) / 128.0f;
                chw[planeSize + idx] = (g - 127.0f) / 128.0f;
                chw[2 * planeSize + idx] = (b - 127.0f) / 128.0f;
            }
        }

        long[] shape = new long[]{1, 3, DETECTOR_HEIGHT, DETECTOR_WIDTH};
        try (OnnxTensor inputTensor = OnnxTensor.createTensor(ortEnv, FloatBuffer.wrap(chw), shape);
             OrtSession.Result result = detectorSession.run(Collections.singletonMap(detectorInputName, inputTensor))) {

            float[][][] scores = (float[][][]) result.get("scores").orElseThrow().getValue();
            float[][][] boxes = (float[][][]) result.get("boxes").orElseThrow().getValue();

            float bestScore = 0.0f;
            int bestIdx = -1;
            int numAnchors = scores[0].length;

            for (int i = 0; i < numAnchors; i++) {
                float faceScore = scores[0][i][1];
                if (faceScore > bestScore) {
                    bestScore = faceScore;
                    bestIdx = i;
                }
            }

            if (bestIdx == -1 || bestScore < DETECTOR_CONFIDENCE_THRESHOLD) {
                throw new IllegalArgumentException(
                        String.format("No clear face detected (confidence: %.2f). Please move closer and look directly at the camera.", bestScore)
                );
            }

            float[] box = boxes[0][bestIdx];
            int imgW = src.getWidth();
            int imgH = src.getHeight();

            float x1 = Math.max(0f, Math.min(1f, box[0])) * imgW;
            float y1 = Math.max(0f, Math.min(1f, box[1])) * imgH;
            float x2 = Math.max(0f, Math.min(1f, box[2])) * imgW;
            float y2 = Math.max(0f, Math.min(1f, box[3])) * imgH;

            float boxW = x2 - x1;
            float boxH = y2 - y1;
            if (boxW < 20 || boxH < 20) {
                throw new IllegalArgumentException("Detected face is too small or too far away. Please move closer to the camera.");
            }

            // Build a square crop centered on the detected face with 12% margin
            float side = Math.max(boxW, boxH) * 1.12f;
            float cx = (x1 + x2) / 2.0f;
            float cy = (y1 + y2) / 2.0f;

            int cropX = Math.max(0, Math.round(cx - side / 2.0f));
            int cropY = Math.max(0, Math.round(cy - side / 2.0f));
            int cropW = Math.min(imgW - cropX, Math.round(side));
            int cropH = Math.min(imgH - cropY, Math.round(side));

            System.out.printf("🎯 [UltraFace] Face detected (conf=%.3f, box=%dx%d in %dx%d frame)%n",
                    bestScore, Math.round(boxW), Math.round(boxH), imgW, imgH);

            return src.getSubimage(cropX, cropY, Math.max(1, cropW), Math.max(1, cropH));

        } catch (OrtException e) {
            throw new RuntimeException("UltraFace inference failed: " + e.getMessage(), e);
        }
    }

    /**
     * Runs OpenCV Zoo SFace (112x112 BGR, raw 0..255 float32) to produce a 128D L2-normalized embedding.
     */
    private double[] runSFaceEmbedding(BufferedImage faceCrop) {
        BufferedImage resized = resizeImage(faceCrop, SFACE_SIZE, SFACE_SIZE);
        float[] chw = new float[3 * SFACE_SIZE * SFACE_SIZE];
        int planeSize = SFACE_SIZE * SFACE_SIZE;

        for (int y = 0; y < SFACE_SIZE; y++) {
            for (int x = 0; x < SFACE_SIZE; x++) {
                int rgb = resized.getRGB(x, y);
                int r = (rgb >> 16) & 0xFF;
                int g = (rgb >> 8) & 0xFF;
                int b = rgb & 0xFF;
                int idx = y * SFACE_SIZE + x;
                // OpenCV SFace expects BGR channel order in [0, 255] float32
                chw[idx] = (float) b;
                chw[planeSize + idx] = (float) g;
                chw[2 * planeSize + idx] = (float) r;
            }
        }

        long[] shape = new long[]{1, 3, SFACE_SIZE, SFACE_SIZE};
        try (OnnxTensor inputTensor = OnnxTensor.createTensor(ortEnv, FloatBuffer.wrap(chw), shape);
             OrtSession.Result result = recognizerSession.run(Collections.singletonMap(recognizerInputName, inputTensor))) {

            Object outVal = result.get(0).getValue();
            float[] rawEmbedding;
            if (outVal instanceof float[][]) {
                rawEmbedding = ((float[][]) outVal)[0];
            } else if (outVal instanceof float[]) {
                rawEmbedding = (float[]) outVal;
            } else {
                throw new IllegalStateException("Unexpected SFace output tensor type: " + outVal.getClass().getName());
            }

            double[] normalized = new double[rawEmbedding.length];
            double normSq = 0.0;
            for (int i = 0; i < rawEmbedding.length; i++) {
                double v = rawEmbedding[i];
                normalized[i] = v;
                normSq += v * v;
            }

            double norm = Math.sqrt(normSq);
            if (norm > 0.0) {
                for (int i = 0; i < normalized.length; i++) {
                    normalized[i] /= norm;
                }
            }

            return normalized;

        } catch (OrtException e) {
            throw new RuntimeException("SFace embedding inference failed: " + e.getMessage(), e);
        }
    }

    private BufferedImage resizeImage(BufferedImage src, int width, int height) {
        BufferedImage resized = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D g2d = resized.createGraphics();
        g2d.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
        g2d.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
        g2d.drawImage(src, 0, 0, width, height, null);
        g2d.dispose();
        return resized;
    }

    private BufferedImage centerSquareCrop(BufferedImage src) {
        int w = src.getWidth();
        int h = src.getHeight();
        int side = Math.min(w, h);
        int x = (w - side) / 2;
        int y = (h - side) / 2;
        return src.getSubimage(x, y, side, side);
    }

    private double computeCosineSimilarity(double[] v1, double[] v2) {
        if (v1 == null || v2 == null || v1.length != v2.length) {
            return 0.0;
        }

        double dot = 0.0;
        double norm1 = 0.0;
        double norm2 = 0.0;

        for (int i = 0; i < v1.length; i++) {
            dot += v1[i] * v2[i];
            norm1 += v1[i] * v1[i];
            norm2 += v2[i] * v2[i];
        }

        if (norm1 <= 0 || norm2 <= 0) return 0.0;
        double sim = dot / (Math.sqrt(norm1) * Math.sqrt(norm2));
        return Math.max(-1.0, Math.min(1.0, sim));
    }

    public double getMatchThreshold() {
        return matchThreshold;
    }
}
