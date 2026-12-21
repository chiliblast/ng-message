package com.ngmessage.ant.test;

import com.ngmessage.ant.config.ServerConfig;
import com.ngmessage.ant.dto.BiometricMatchResult;
import com.ngmessage.ant.service.FaceRecognitionService;

import javax.imageio.ImageIO;
import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.file.Files;
import java.util.Base64;

public class OnnxFaceVerificationTest {

    public static void main(String[] args) throws Exception {
        System.out.println("==================================================================");
        System.out.println("🧪 Testing Offline ONNX Face Recognition (UltraFace + SFace)");
        System.out.println("==================================================================");

        ServerConfig config = new ServerConfig();
        FaceRecognitionService faceService = new FaceRecognitionService(config);

        File f1 = new File("../client/public/images/user/user-01.jpg");
        File f2 = new File("../client/public/images/user/user-02.jpg");
        File f3 = new File("../client/public/images/user/user-03.jpg");

        String b64User1 = encodeFile(f1);
        String b64User2 = encodeFile(f2);
        String b64User3 = encodeFile(f3);

        // Create a slightly shifted + brightness-adjusted copy of user-01 (simulates second webcam frame of same person)
        String b64User1Variant = createBrighterShiftedVariant(ImageIO.read(f1));

        // 1. Enroll user-01
        System.out.println("\n1️⃣  Enrolling user-01...");
        String templateUser1 = faceService.extractTemplateJson(b64User1);
        System.out.println("   Template length: " + templateUser1.length() + " chars");

        // 2. Match user-01 against same image
        System.out.println("\n2️⃣  Matching user-01 vs user-01 (exact same photo)...");
        BiometricMatchResult rSame = faceService.match(b64User1, templateUser1);
        System.out.printf("   Matched: %b | Score: %.4f | Threshold: %.2f%n", rSame.isMatched(), rSame.getScore(), rSame.getThreshold());
        if (!rSame.isMatched()) throw new RuntimeException("Expected same person to MATCH!");

        // 3. Match user-01 against shifted/brighter variant of user-01
        System.out.println("\n3️⃣  Matching user-01 vs user-01 (brighter/shifted frame)...");
        BiometricMatchResult rVariant = faceService.match(b64User1Variant, templateUser1);
        System.out.printf("   Matched: %b | Score: %.4f | Threshold: %.2f%n", rVariant.isMatched(), rVariant.getScore(), rVariant.getThreshold());
        if (!rVariant.isMatched()) throw new RuntimeException("Expected brighter/shifted same person to MATCH!");

        // 4. Match user-02 against user-01 (DIFFERENT PERSON -> MUST FAIL)
        System.out.println("\n4️⃣  Matching user-02 vs user-01 (DIFFERENT person)...");
        BiometricMatchResult rDiff12 = faceService.match(b64User2, templateUser1);
        System.out.printf("   Matched: %b | Score: %.4f | Threshold: %.2f%n", rDiff12.isMatched(), rDiff12.getScore(), rDiff12.getThreshold());
        if (rDiff12.isMatched()) throw new RuntimeException("SECURITY FAILURE: Different person (user-02) falsely matched user-01!");

        // 5. Match user-03 against user-01 (DIFFERENT PERSON -> MUST FAIL)
        System.out.println("\n5️⃣  Matching user-03 vs user-01 (DIFFERENT person)...");
        BiometricMatchResult rDiff13 = faceService.match(b64User3, templateUser1);
        System.out.printf("   Matched: %b | Score: %.4f | Threshold: %.2f%n", rDiff13.isMatched(), rDiff13.getScore(), rDiff13.getThreshold());
        if (rDiff13.isMatched()) throw new RuntimeException("SECURITY FAILURE: Different person (user-03) falsely matched user-01!");

        // 6. Match blank non-face image (MUST FAIL with no face detected)
        System.out.println("\n6️⃣  Matching blank non-face image (MUST REJECT)...");
        String blankB64 = createBlankImage();
        BiometricMatchResult rBlank = faceService.match(blankB64, templateUser1);
        System.out.printf("   Matched: %b | Details: %s%n", rBlank.isMatched(), rBlank.getDetails());
        if (rBlank.isMatched()) throw new RuntimeException("Blank image should never match!");

        System.out.println("\n==================================================================");
        System.out.println("🎉 ALL ONNX FACE RECOGNITION VERIFICATION TESTS PASSED!");
        System.out.println("==================================================================");
    }

    private static String encodeFile(File f) throws Exception {
        byte[] bytes = Files.readAllBytes(f.toPath());
        return Base64.getEncoder().encodeToString(bytes);
    }

    private static String createBrighterShiftedVariant(BufferedImage src) throws Exception {
        int w = src.getWidth();
        int h = src.getHeight();
        BufferedImage out = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB);
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                int sx = Math.min(w - 1, Math.max(0, x - 3));
                int sy = Math.min(h - 1, Math.max(0, y - 2));
                int rgb = src.getRGB(sx, sy);
                int r = Math.min(255, ((rgb >> 16) & 0xFF) + 18);
                int g = Math.min(255, ((rgb >> 8) & 0xFF) + 18);
                int b = Math.min(255, (rgb & 0xFF) + 18);
                out.setRGB(x, y, (r << 16) | (g << 8) | b);
            }
        }
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        ImageIO.write(out, "jpg", baos);
        return Base64.getEncoder().encodeToString(baos.toByteArray());
    }

    private static String createBlankImage() throws Exception {
        BufferedImage img = new BufferedImage(320, 240, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = img.createGraphics();
        g.setColor(Color.DARK_GRAY);
        g.fillRect(0, 0, 320, 240);
        g.dispose();
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        ImageIO.write(img, "png", baos);
        return Base64.getEncoder().encodeToString(baos.toByteArray());
    }
}
