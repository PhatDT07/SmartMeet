require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
app.use(cors({
    origin: '*',
    exposedHeaders: ['X-AI-Model']
}));
app.use(express.json({ limit: '2mb' }));

// Health check cho backend
app.get('/api/health', (req, res) => {
    res.json({
        ok: true,
        model: DEFAULT_MODELS[0],
        hasApiKey: Boolean(getGenAIClient())
    });
});

// Serve SmartMeet.html tại trang chủ nếu có (khi chạy local), hoặc trả JSON thông tin API (khi chạy backend độc lập)
const htmlPath = path.join(__dirname, 'SmartMeet.html');
app.get('/', (req, res) => {
    if (fs.existsSync(htmlPath)) {
        const html = fs.readFileSync(htmlPath, 'utf8');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.send(html);
    }
    res.json({
        service: 'SmartMeet AI Backend',
        ok: true,
        model: DEFAULT_MODELS[0],
        endpoints: ['/api/health', '/api/summarize-stream', '/api/summarize', '/api/transcribe-audio']
    });
});

// Khởi tạo Gemini API ưu tiên dòng Gemini 3.5 tốc độ cao (có fallback tự động)
const DEFAULT_MODELS = [
    process.env.GEMINI_MODEL,
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-2.5-flash'
].filter(Boolean);

function getGenAIClient() {
    // Tự động nạp lại .env nếu người dùng vừa điền GEMINI_API_KEY mà chưa restart server
    if (!process.env.GEMINI_API_KEY || !process.env.GEMINI_API_KEY.trim()) {
        require('dotenv').config({ override: true });
    }
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) return null;
    return new GoogleGenerativeAI(apiKey);
}

function buildPrompt(meetingText) {
    return `Bạn là trợ lý họp AI tốc độ cao, thông thạo Tiếng Việt, Tiếng Anh (bao gồm nói chêm song ngữ Việt-Anh) và Tiếng Nhật.
Đọc đoạn nội dung cuộc họp dưới đây (có thể pha trộn song ngữ [VI-EN] và Tiếng Nhật [JA], kèm mốc thời gian như [00:15]) và trả về kết quả bằng **HTML thuần** (KHÔNG bọc trong \`\`\`html, chỉ dùng <h4>, <ul>, <li>, <strong>, <span class="text-indigo-600 font-mono text-xs">) gồm 3 phần ngắn gọn bằng Tiếng Việt:

<h4>1. Tóm tắt chính (Summary)</h4>
- Tóm tắt súc tích các ý chính, giữ lại mốc thời gian [MM:SS] tương ứng nếu có.
- Tự động hiệu đính các từ tiếng Anh bị nhận diện giọng nói sai chính tả trong câu song ngữ Việt-Anh, và dịch tự nhiên các đoạn tiếng Anh/tiếng Nhật sang tiếng Việt.

<h4>2. Đầu việc cần làm (Action Items)</h4>
- Liệt kê cụ thể: Việc cần làm, Người phụ trách (nếu có), Thời hạn / Mốc thời gian nhắc tới.

<h4>3. Điểm nhấn & Quyết định quan trọng</h4>
- Các quyết định đã chốt hoặc câu hỏi cần theo dõi thêm.

Nội dung cuộc họp:
"""
${meetingText}
"""`;
}

function cleanHtmlChunk(text) {
    return text.replace(/```html\s*/gi, '').replace(/```/g, '');
}

async function getWorkingStream(content, maxOutputTokens = 4096) {
    const genAI = getGenAIClient();
    if (!genAI) {
        const err = new Error('Chưa cấu hình GEMINI_API_KEY trên server.');
        err.statusCode = 400;
        throw err;
    }

    let lastError;
    for (const modelName of DEFAULT_MODELS) {
        // Thử tắt thinking để tốc độ phản hồi nhanh nhất; nếu model không hỗ trợ thì chạy chuẩn
        const configs = [
            { temperature: 0.2, maxOutputTokens, thinkingConfig: { thinkingBudget: 0 } },
            { temperature: 0.2, maxOutputTokens }
        ];
        for (const generationConfig of configs) {
            try {
                const model = genAI.getGenerativeModel({ model: modelName, generationConfig });
                const streamResult = await model.generateContentStream(content, { timeout: 25000 });
                return { streamResult, modelName };
            } catch (err) {
                lastError = err;
                console.warn(`Model ${modelName} thất bại, thử cấu hình/model dự phòng...`, err.message);
            }
        }
    }
    throw lastError;
}

// Endpoint chép lời trực tiếp từ file ghi âm cuộc họp (hỗ trợ cả tiếng từ Tab Google Meet/Zoom + Micro, đa ngôn ngữ Việt/Anh/Nhật)
app.post('/api/transcribe-audio', express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '25mb' }), async (req, res) => {
    try {
        if (!req.body || !Buffer.isBuffer(req.body) || req.body.length === 0) {
            return res.status(400).json({ success: false, message: 'Không nhận được dữ liệu âm thanh.' });
        }

        const rawContentType = (req.headers['content-type'] || 'audio/webm').split(';')[0].trim();
        const mimeType = rawContentType.startsWith('audio/') ? rawContentType : 'audio/webm';
        const langHint = req.headers['x-lang-hint'] || 'vi-en';

        const audioPrompt = `Bạn là chuyên gia chép lời cuộc họp đa ngôn ngữ (Tiếng Việt, Tiếng Anh, song ngữ Việt-Anh và Tiếng Nhật).
Hãy nghe toàn bộ đoạn ghi âm cuộc họp này (có thể có nhiều người nói từ Google Meet/Zoom và từ micro) và chép lại đầy đủ nội dung theo từng đoạn nói kèm mốc thời gian chính xác.
Ngữ cảnh ngôn ngữ chính người dùng chọn: ${langHint === 'ja-JP' ? 'Tiếng Nhật (có thể xen Việt/Anh)' : 'Song ngữ Việt + Anh (có thể xen Tiếng Nhật)'}.

Yêu cầu định dạng:
- CHỈ trả về JSON hợp lệ (KHÔNG giải thích thêm, KHÔNG bọc markdown \`\`\`json) theo cấu trúc:
{
  "segments": [
    {
      "time": "MM:SS",
      "seconds": 0,
      "lang": "VI-EN hoặc JA",
      "speaker": "Người nói 1",
      "text": "Nguyên văn lời nói (giữ nguyên song ngữ Việt-Anh hoặc tiếng Nhật chuẩn chính tả)",
      "translation": "Dịch sang tiếng Việt nếu câu gốc hoàn toàn là tiếng Anh hoặc tiếng Nhật; nếu đã là tiếng Việt hoặc Việt-Anh dễ hiểu thì để chuỗi rỗng"
    }
  ]
}
- Ghi đúng mốc thời gian bắt đầu mỗi câu nói (time & seconds).
- Không bịa đặt nội dung nếu đoạn audio chỉ là tiếng im lặng (nếu không có lời nói, trả về {"segments": []}).`;

        const contentParts = [
            {
                inlineData: {
                    mimeType,
                    data: req.body.toString('base64')
                }
            },
            { text: audioPrompt }
        ];

        const { streamResult, modelName } = await getWorkingStream(contentParts, 8192);
        const response = await streamResult.response;
        let rawText = response.text().trim();
        rawText = rawText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();

        let parsed;
        try {
            parsed = JSON.parse(rawText);
        } catch (_) {
            const match = rawText.match(/\{[\s\S]*\}/);
            if (match) {
                parsed = JSON.parse(match[0]);
            } else {
                parsed = { segments: [] };
            }
        }

        res.json({
            success: true,
            model: modelName,
            segments: Array.isArray(parsed.segments) ? parsed.segments : []
        });
    } catch (error) {
        console.error('LỖI CHÉP LỜI AUDIO:', error);
        const status = error.statusCode || 500;
        res.status(status).json({
            success: false,
            message: error.statusCode === 400
                ? error.message
                : 'Lỗi khi chép lời âm thanh bằng Gemini AI. Vui lòng kiểm tra GEMINI_API_KEY trong file .env.'
        });
    }
});

// Endpoint streaming giúp phản hồi hiển thị tức thì từng chữ
app.post('/api/summarize-stream', async (req, res) => {
    try {
        const { meetingText } = req.body || {};
        if (!meetingText || !meetingText.trim()) {
            return res.status(400).json({ success: false, message: 'Nội dung cuộc họp trống.' });
        }

        const prompt = buildPrompt(meetingText.trim());
        const { streamResult, modelName } = await getWorkingStream(prompt);

        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('X-AI-Model', modelName);
        if (typeof res.flushHeaders === 'function') {
            res.flushHeaders();
        }

        for await (const chunk of streamResult.stream) {
            const chunkText = cleanHtmlChunk(chunk.text());
            if (chunkText) {
                res.write(chunkText);
            }
        }
        res.end();
    } catch (error) {
        console.error('LỖI STREAMING AI:', error);
        const status = error.statusCode || 500;
        if (!res.headersSent) {
            res.status(status).json({
                success: false,
                message: error.statusCode === 400
                    ? error.message
                    : 'Lỗi khi gọi Gemini AI. Vui lòng kiểm tra GEMINI_API_KEY trong file .env.'
            });
        } else {
            res.end();
        }
    }
});

// Giữ tương thích endpoint cũ /api/summarize
app.post('/api/summarize', async (req, res) => {
    try {
        const { meetingText } = req.body || {};
        if (!meetingText || !meetingText.trim()) {
            return res.status(400).json({ success: false, message: 'Nội dung cuộc họp trống.' });
        }

        const prompt = buildPrompt(meetingText.trim());
        const { streamResult, modelName } = await getWorkingStream(prompt);
        const response = await streamResult.response;
        const responseText = cleanHtmlChunk(response.text());

        res.json({ success: true, model: modelName, data: responseText });
    } catch (error) {
        console.error('LỖI CHI TIẾT TỪ GOOGLE:', error);
        const status = error.statusCode || 500;
        res.status(status).json({
            success: false,
            message: error.statusCode === 400
                ? error.message
                : 'Lỗi khi gọi Gemini AI. Vui lòng kiểm tra GEMINI_API_KEY trong file .env.'
        });
    }
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Server đang chạy tại http://localhost:${PORT}`);
        console.log(`AI Model ưu tiên: ${DEFAULT_MODELS[0]} (hỗ trợ streaming phản hồi nhanh)`);
    });
}

module.exports = app;
