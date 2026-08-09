require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
app.use(cors());
app.use(express.json());

// Khởi tạo Gemini API
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

app.post('/api/summarize', async (req, res) => {
    try {
        const { meetingText } = req.body;
        
        // ĐÃ ĐỔI SANG DÙNG MODEL KHÁC (GEMINI-PRO) CHẠY ỔN ĐỊNH HƠN
        const model = genAI.getGenerativeModel({ model: "gemini-pro" });

        const prompt = `
        Bạn là một trợ lý AI trong cuộc họp. Hãy đọc đoạn hội thoại sau và thực hiện 3 việc:
        1. Tóm tắt ngắn gọn nội dung (Summary).
        2. Liệt kê các công việc cần làm (Action Items) và người phụ trách.
        3. Định dạng kết quả bằng HTML đơn giản (dùng thẻ <ul>, <li>, <strong>) để hiển thị lên web.
        
        Nội dung cuộc họp:
        "${meetingText}"
        `;

        const result = await model.generateContent(prompt);
        const responseText = result.response.text();

        res.json({ success: true, data: responseText });

    } catch (error) {
        console.error("LỖI CHI TIẾT TỪ GOOGLE:", error);
        res.status(500).json({ success: false, message: "Lỗi khi gọi AI" });
    }
});

const PORT = 3000;
app.listen(PORT, () => {
    console.log(`Server đang chạy tại http://localhost:${PORT}`);
    console.log(`Đang sử dụng AI Model: gemini-pro`);
});