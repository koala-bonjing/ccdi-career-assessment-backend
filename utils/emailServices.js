// utils/emailServices.js
const axios = require("axios");
require("dotenv").config();

exports.sendVerificationCode = async (email, fullName, code) => {
  try {
    // Optional: debug log
    if (!process.env.BREVO_API_KEY) {
      console.error("❌ BREVO_API_KEY is not set in environment variables");
      return false;
    }

    const response = await axios.post(
      "https://api.brevo.com/v3/smtp/email", // ✅ no trailing spaces
      {
        sender: {
          name: "CCDI Career Assessment Test",
          email: "careerassessment.verifcode@gmail.com",
        },
        to: [
          {
            email: email,
            name: fullName || "Student",
          },
        ],
        subject: "Verify Your Email - CCDI Career Assessment",
        htmlContent: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <p>Hello ${fullName || "there"},</p>
            <p>Thank you for signing up for the CCDI Career Assessment Platform.</p>
            <p>Your verification code is:</p>
            <div style="background-color: #f5f5f5; padding: 15px; margin: 20px 0; text-align: center; font-size: 32px; font-weight: bold; letter-spacing: 5px; color: #333;">
              ${code}
            </div>
            <p>This code will expire in 10 minutes.</p>
            <p>If you didn't request this code, please ignore this email.</p>
            <p>Best regards,<br>
            CCDI Sorsogon Team<br>
            Computer Communication Development Institute</p>
            <hr style="border: none; border-top: 1px solid #ddd; margin: 20px 0;">
            <p style="font-size: 12px; color: #666;">
              Need help? Visit <a href="https://www.ccdisorsogon.edu.ph" style="color: #0066cc;">www.ccdisorsogon.edu.ph</a>
            </p>
          </div>
        `,
      },
      {
        headers: {
          accept: "application/json",
          "api-key": process.env.BREVO_API_KEY, // ✅ CORRECT HEADER NAME
          "content-type": "application/json",
        },
      }
    );

    console.log(`✅ ✉️ Verification email sent to ${email}`);
    return true;
  } catch (error) {
    console.error(
      "❌ Brevo email error:",
      error.response?.data || error.message
    );
    return false;
  }
};

// 🔐 NEW: Send Password Reset Code
exports.sendPasswordResetEmail = async (email, fullName, resetCode) => {
  try {
    if (!process.env.BREVO_API_KEY) {
      console.error("❌ BREVO_API_KEY is not set in environment variables");
      return false;
    }

    const response = await axios.post(
      "https://api.brevo.com/v3/smtp/email",
      {
        sender: {
          name: "CCDI Career Assessment Test",
          email: "careerassessment.verifcode@gmail.com",
        },
        to: [
          {
            email: email,
            name: fullName || "Student",
          },
        ],
        subject: "🔐 Password Reset Request - CCDI Career Assessment",
        htmlContent: `
          <!DOCTYPE html>
          <html>
          <head>
            <style>
              body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
              .container { max-width: 600px; margin: 0 auto; padding: 20px; }
              .header { 
                background: linear-gradient(135deg, #A41D31 0%, #EC2326 100%); 
                color: white; 
                padding: 30px; 
                text-align: center; 
                border-radius: 10px 10px 0 0; 
              }
              .content { 
                background: #ffffff; 
                padding: 30px; 
                border: 1px solid #e0e0e0; 
                border-top: none;
              }
              .code-box { 
                background: #fff5f5; 
                border: 3px dashed #EC2326; 
                border-radius: 8px; 
                padding: 20px; 
                text-align: center; 
                margin: 20px 0; 
              }
              .code { 
                font-size: 36px; 
                font-weight: bold; 
                color: #EC2326; 
                letter-spacing: 8px; 
                font-family: 'Courier New', monospace;
              }
              .warning-box { 
                background: #fff3cd; 
                border-left: 4px solid #ffc107; 
                padding: 15px; 
                margin: 20px 0; 
                border-radius: 4px; 
              }
              .footer { 
                background: #f5f5f5; 
                padding: 20px; 
                text-align: center; 
                font-size: 12px; 
                color: #666; 
                border-radius: 0 0 10px 10px; 
              }
              .icon { font-size: 48px; margin-bottom: 10px; }
              ul { margin: 10px 0; padding-left: 20px; }
              li { margin: 5px 0; }
            </style>
          </head>
          <body>
            <div class="container">
              <div class="header">
                <div class="icon">🔐</div>
                <h1 style="margin: 0;">Password Reset Request</h1>
                <p style="margin: 10px 0 0 0; opacity: 0.9;">CCDI Career Assessment Platform</p>
              </div>
              
              <div class="content">
                <h2>Hello ${fullName || "Student"},</h2>
                <p>We received a request to reset your password for your CCDI Career Assessment account.</p>
                <p>To reset your password, please use the following <strong>6-digit verification code</strong>:</p>
                
                <div class="code-box">
                  <p style="margin: 0; font-size: 14px; color: #666;">Your Password Reset Code</p>
                  <div class="code">${resetCode}</div>
                  <p style="margin: 10px 0 0 0; font-size: 12px; color: #999;">⏰ This code expires in 15 minutes</p>
                </div>
                
                <div class="warning-box">
                  <strong>⚠️ Security Notice:</strong>
                  <ul style="margin: 10px 0; padding-left: 20px;">
                    <li><strong>Never share</strong> this code with anyone</li>
                    <li>CCDI staff will <strong>never ask</strong> for this code</li>
                    <li>If you didn't request this reset, <strong>ignore this email</strong> and your password will remain unchanged</li>
                  </ul>
                </div>
                
                <p><strong>What to do next:</strong></p>
                <ol>
                  <li>Return to the password reset page</li>
                  <li>Enter the 6-digit code above</li>
                  <li>Create a new strong password (at least 8 characters)</li>
                </ol>
                
                <p style="margin-top: 30px;">Best regards,<br>
                <strong>CCDI Sorsogon Team</strong><br>
                Computer Communication Development Institute</p>
              </div>
              
              <div class="footer">
                <p style="margin: 0 0 10px 0;">© ${new Date().getFullYear()} CCDI Sorsogon. All rights reserved.</p>
                <p style="margin: 0 0 10px 0;">This is an automated email. Please do not reply.</p>
                <p style="margin: 0;">Need help? Visit <a href="https://www.ccdisorsogon.edu.ph" style="color: #0066cc;">www.ccdisorsogon.edu.ph</a></p>
                <p style="margin: 10px 0 0 0; color: #999;">
                  🔒 If you didn't request a password reset, please contact support immediately.
                </p>
              </div>
            </div>
          </body>
          </html>
        `,
      },
      {
        headers: {
          accept: "application/json",
          "api-key": process.env.BREVO_API_KEY,
          "content-type": "application/json",
        },
      }
    );

    console.log(`✅ 🔐 Password reset email sent to ${email}`);
    return true;
  } catch (error) {
    console.error(
      "❌ Brevo password reset email error:",
      error.response?.data || error.message
    );
    return false;
  }
};