import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import dotenv from "dotenv";

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      }
    }
  });

  // API constraints: Search up to N leads. N could be big but Gemini output is tokens limited.
  // We'll limit it to ~30-50 per request. The UI can paginate or loop.
  app.post("/api/leads", async (req, res) => {
    try {
        const { category, location, count = 20, exclude = [] } = req.body;
        
        if (!category || !location) {
            return res.status(400).json({ error: "Category and location are required." });
        }

        const excludeText = exclude.length > 0 ? `DO NOT include any of these businesses (user complained about repeated businesses, so strictly avoid these): ${exclude.join(", ")}` : "";

        const prompt = `You are a professional B2B lead generation expert. 
The user is looking for real businesses in India.
Category/Occupation: ${category}
Location: ${location}
Requested Count: up to ${count}
${excludeText}

CRITICAL INSTRUCTIONS FOR THIS TASK:
1. ADVANCED SEARCH OPERATORS: To get the most accurate, unique, and local results, you MUST use advanced Google Search operators in your queries:
   - Use the minus sign (-) to exclude unwanted terms, generic sites, or previously found businesses (e.g., ${category} ${location} -justdial -jd -indiamart).
   - If excluding specific businesses, add them to your query with minus signs: -"${exclude.slice(0, 3).join('" -"')}").
   - Use quotes ("") for exact matches of niche terms if needed.
2. ACCURATE PHONE NUMBERS (MANDATORY): The user noticed many Phone Numbers in previous results were wrong or not listed. You MUST use your Google Search tool to check Google Maps and verify the correct phone number for EVERY single business you return. If a business does not have a verified, correct phone number on Google Maps or their official website, YOU MUST SKIP IT. Ensure phone numbers are legitimate Indian numbers.
3. STRICTLY UNIQUE BUSINESSES: The user complained about getting repeated businesses. Pay strict attention to the excluded businesses list above. DO NOT return any business that is even slightly similar to the ones in the exclude list.
4. FIND NEW / UNTAPPED LEADS: Go beyond the first page of Google. Actively dig for lesser-known businesses, independent spots, newly opened places, or those with smaller social media footprints.
5. NO CHAINS: If a business is a large chain with multiple branches, ONLY list their main location or skip it entirely. Do NOT list multiple branches of the same business.

Return the result as a JSON array of objects. 
ONLY array of objects, nothing else. DO NOT use markdown code blocks (\`\`\`json). Just the raw JSON.
Each object should have the following exact keys:
- "name": The real name of the business
- "address": The real address of the business in the given location
- "phone": The verified contact Indian phone number. This is MANDATORY. Do not return "Not found" or empty string.
- "instagram": The instagram username / handle link (if found, otherwise "Not found")
- "mapsUrl": ALWAYS use this format: "https://www.google.com/maps/search/?api=1&query=" followed by the URL-encoded business name and location. NEVER use short links like maps.app.goo.gl or g.page.

Generate exactly ${count} results if possible, but focus heavily on ACCURACY over quantity.`;

        const response = await ai.models.generateContent({
            model: "gemini-2.5-flash",
            contents: prompt,
            config: {
                tools: [{ googleSearch: {} }],
                systemInstruction: "You are an expert lead generation AI. You must ONLY output a raw JSON array of objects. Absolutely NO markdown formatting, NO conversational text. Just the JSON array. Start with '[' and end with ']'",
                temperature: 0.1, // Low temp for more factual results
            },
        });

        const textOutput = response.text || "";
        
        // Try to parse the text as JSON, stripping out potential markdown if the model hallucinated it
        let jsonStr = textOutput.trim();
        const arrayMatch = jsonStr.match(/\[[\s\S]*\]/);
        if (arrayMatch) {
            jsonStr = arrayMatch[0];
        }

        let leads = [];
        try {
            leads = JSON.parse(jsonStr);
            if (!Array.isArray(leads)) {
                throw new Error("AI did not return an array.");
            }
            // Validate phone number and instagram handle format
            leads = leads.map(lead => {
                const phone = lead.phone ? String(lead.phone).trim() : "";
                const cleanDigitStr = phone.replace(/\D/g, "");
                // Allow standard 10-digit mobiles, with or without country codes, as well as typical landlines (8 to 15 digits)
                const isPhoneValid = cleanDigitStr.length >= 8 && cleanDigitStr.length <= 15;
                
                let instagram = lead.instagram ? String(lead.instagram).trim() : "";
                let isInstagramValid = true;
                if (instagram && instagram.toLowerCase() !== "not found") {
                    let handle = instagram;
                    if (handle.startsWith('http')) {
                        handle = handle.replace(/https?:\/\/(www\.)?instagram\.com\//i, '').split('/')[0].replace(/\?.*/, '');
                    }
                    handle = handle.replace(/^@/, '');
                    isInstagramValid = /^[a-zA-Z0-9._]{1,30}$/.test(handle);
                }

                return {
                    ...lead,
                    phone: phone,
                    isPhoneValid: phone.toLowerCase() !== "not found" ? isPhoneValid : false,
                    isInstagramValid: instagram.toLowerCase() !== "not found" ? isInstagramValid : false
                };
            });
        } catch (parseError: any) {
            console.error("Failed to parse JSON from Gemini", textOutput);
            return res.status(502).json({ 
                error: parseError?.message?.includes("AI did not return an array")
                    ? "AI generated an invalid format (not a list). This can happen with complex queries. Please try again or reduce the batch size."
                    : "The AI produced malformed JSON. This happens occasionally with complex data. Please try again with a smaller batch size.", 
                rawOutput: textOutput 
            });
        }

        res.json({ leads });
    } catch (e: any) {
        const errMsg = e.message || String(e);
        if (errMsg.includes('429') || errMsg.includes('Quota exceeded') || errMsg.includes('RESOURCE_EXHAUSTED')) {
            console.warn("Gemini API rate limit exceeded");
            let retryWaitSecs = 60;
            const match = errMsg.match(/Please retry in ([0-9.]+)s/);
            if (match) {
                retryWaitSecs = Math.ceil(parseFloat(match[1])) + 1; // +1s buffer
            }
            return res.status(429).json({ 
                error: `API rate limit reached. Waiting ${retryWaitSecs}s to continue...`,
                waitTime: retryWaitSecs * 1000 
            });
        }
        if (errMsg.includes('502') || errMsg.includes('503') || errMsg.includes('Bad Gateway') || errMsg.includes('Service Unavailable')) {
            console.warn("Gemini API returned 502/503 Temporary Error");
            return res.status(502).json({
                error: `Temporary AI Server Error. Auto-retrying in 10s...`,
                waitTime: 10000
            });
        }
        console.error("Error generating leads", e);
        res.status(500).json({ error: e.message || "An unexpected error occurred." });
    }
  });


  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    // Support React Router
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
