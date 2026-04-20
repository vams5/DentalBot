(function() {
  // 1. configuration
  const script = document.currentScript;
  const businessId = script.getAttribute('data-business-id');
  const vapiAssistantId = script.getAttribute('data-vapi-assistant-id');
  const supabaseAnonKey = script.getAttribute('data-supabase-anon-key') || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRoanhsdm5nYmp1aWJ0ZmNwbWttIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQ4MDI2NDAsImV4cCI6MjA5MDM3ODY0MH0.crVLVRNG4hJECyNTb9BqM8eyfcokUE3pvZ4Yd3WprNQ';
  const supabaseUrl = 'https://dhjxlvngbjuibtfcpmkm.supabase.co'; 
  // Actually, I should probably pass the function URL or use a relative path if they are on the same domain, 
  // but usually widgets call a fixed API. I'll use placeholders for now.
  const apiBase = `${supabaseUrl}/functions/v1`;

  // Generate or retrieve Session ID
  let sessionId = localStorage.getItem('dental_ai_session_id');
  if (!sessionId) {
    sessionId = 'sess_' + Math.random().toString(36).substr(2, 9);
    localStorage.setItem('dental_ai_session_id', sessionId);
  }

  // 2. Styles (Inlined for "single file" requirement)
  const styles = `
    :host {
      --primary-color: #00d2ff;
      --secondary-color: #3a7bd5;
      --bg-gradient: linear-gradient(135deg, #00d2ff 0%, #3a7bd5 100%);
      --chat-bg: rgba(255, 255, 255, 0.95);
      --glass-bg: rgba(255, 255, 255, 0.7);
      --glass-border: rgba(255, 255, 255, 0.3);
      --text-main: #2c3e50;
      --text-muted: #7f8c8d;
      --shadow: 0 8px 32px 0 rgba(31, 38, 135, 0.2);
      --font-family: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    #dental-widget-container {
      position: fixed;
      bottom: 20px;
      right: 20px;
      z-index: 999999;
      font-family: var(--font-family);
    }

    .widget-toggle {
      width: 65px;
      height: 65px;
      border-radius: 50%;
      background: var(--bg-gradient);
      box-shadow: var(--shadow);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
      border: none;
      font-size: 30px;
      outline: none;
    }

    .widget-toggle:hover { transform: scale(1.1) rotate(5deg); }

    .chat-window {
      position: absolute;
      bottom: 85px;
      right: 0;
      width: 380px;
      height: 600px;
      max-height: calc(100vh - 120px);
      background: var(--chat-bg);
      backdrop-filter: blur(15px);
      -webkit-backdrop-filter: blur(15px);
      border: 1px solid var(--glass-border);
      border-radius: 24px;
      box-shadow: var(--shadow);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      transform: translateY(20px) scale(0.95);
      opacity: 0;
      visibility: hidden;
      transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
    }

    .chat-window.open {
      transform: translateY(0) scale(1);
      opacity: 1;
      visibility: visible;
    }

    .chat-header {
      padding: 20px;
      background: var(--bg-gradient);
      color: white;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .clinic-logo {
      width: 40px;
      height: 40px;
      background: white;
      border-radius: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20px;
      margin-right: 12px;
    }

    .chat-header h3 { margin: 0; font-size: 16px; font-weight: 600; }

    .chat-close { background: none; border: none; color: white; cursor: pointer; font-size: 20px; }

    .message-area {
      flex: 1;
      padding: 20px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
      background: rgba(255,255,255,0.5);
    }

    .message {
      max-width: 85%;
      padding: 12px 16px;
      border-radius: 18px;
      font-size: 14px;
      line-height: 1.5;
    }

    .message.user {
      align-self: flex-end;
      background: var(--secondary-color);
      color: white;
      border-bottom-right-radius: 4px;
    }

    .message.assistant {
      align-self: flex-start;
      background: white;
      color: var(--text-main);
      border-bottom-left-radius: 4px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.05);
    }

    .input-area {
      padding: 15px 20px;
      background: white;
      display: flex;
      gap: 10px;
      align-items: center;
      border-top: 1px solid #f0f0f0;
    }

    .input-area input {
      flex: 1;
      border: 1px solid #eee;
      border-radius: 20px;
      padding: 10px 15px;
      outline: none;
      font-size: 14px;
    }

    .btn-send {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      background: var(--bg-gradient);
      border: none;
      color: white;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .btn-mic {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      background: #f0f0f0;
      border: none;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
    }

    .btn-mic.active {
      background: #e74c3c;
      color: white;
      animation: pulse 1.5s infinite;
    }

    @keyframes pulse {
      0% { transform: scale(1); }
      50% { transform: scale(1.1); }
      100% { transform: scale(1); }
    }

    .booking-card {
      background: #f0fff4;
      border: 1px solid #c6f6d5;
      color: #2f855a;
      padding: 12px;
      border-radius: 12px;
      margin-top: 5px;
      font-size: 13px;
    }

    .typing-indicator { font-size: 12px; color: #aaa; margin-bottom: 5px; display: none; }
  `;

  // 3. Template
  const html = `
    <div id="dental-widget-container">
      <button class="widget-toggle" id="toggle-btn" style="display: flex !important; visibility: visible !important; opacity: 1 !important;">🦷</button>
      <div class="chat-window" id="chat-window">
        <div class="chat-header">
          <div style="display: flex; align-items: center;">
            <div class="clinic-logo">🦷</div>
            <h3>Dental Assistant</h3>
          </div>
          <button class="chat-close" id="close-btn">×</button>
        </div>
        <div class="message-area" id="message-area">
          <div class="message assistant">Hello! How can I help you today?</div>
        </div>
        <div id="typing" class="typing-indicator" style="padding: 0 20px;">Assistant is typing...</div>
        <div class="input-area">
          <input type="text" id="user-input" placeholder="Type a message...">
          <button class="btn-mic" id="mic-btn" style="display: ${vapiAssistantId ? 'flex' : 'none'}">🎤</button>
          <button class="btn-send" id="send-btn">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
          </button>
        </div>
      </div>
    </div>
  `;

  // 4. Initialization
  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.bottom = '0';
  host.style.right = '0';
  host.style.zIndex = '999999';
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });
  
  const styleTag = document.createElement('style');
  styleTag.textContent = styles;
  shadow.appendChild(styleTag);
  
  const container = document.createElement('div');
  container.innerHTML = html;
  shadow.appendChild(container);

  // DOM Elements
  const toggleBtn = shadow.getElementById('toggle-btn');
  const closeBtn = shadow.getElementById('close-btn');
  const chatWindow = shadow.getElementById('chat-window');
  const messageArea = shadow.getElementById('message-area');
  const userInput = shadow.getElementById('user-input');
  const sendBtn = shadow.getElementById('send-btn');
  const micBtn = shadow.getElementById('mic-btn');
  const typingIndicator = shadow.getElementById('typing');

  let vapi = null;
  let isCalling = false;

  // Toggle Window
  toggleBtn.onclick = () => chatWindow.classList.toggle('open');
  closeBtn.onclick = () => chatWindow.classList.remove('open');

  // Sync Channel for cross-tab updates on same origin
  const syncChannel = new BroadcastChannel('dental_booking_sync');
  syncChannel.onmessage = (event) => {
    if (event.data.type === 'REFRESH_BOOKINGS') {
       // Optional: could trigger local UI updates if needed
    }
  };

  // Add Message
  function addMessage(text, role, booking = null) {
    const msg = document.createElement('div');
    msg.className = `message ${role}`;
    msg.textContent = text;
    messageArea.appendChild(msg);

    if (booking) {
      const card = document.createElement('div');
      card.className = 'booking-card';
      card.innerHTML = `<strong>Booking Confirmed!</strong><br>${booking.service}<br>${booking.slot_display}`;
      messageArea.appendChild(card);
      
      // Notify parent page and other tabs
      const event = new CustomEvent('booking-confirmed', { detail: booking });
      window.dispatchEvent(event);
      syncChannel.postMessage({ type: 'REFRESH_BOOKINGS', booking });
    }

    messageArea.scrollTop = messageArea.scrollHeight;
  }

  // Send Logic
  async function sendMessage() {
    const text = userInput.value.trim();
    if (!text) return;

    userInput.value = '';
    addMessage(text, 'user');
    typingIndicator.style.display = 'block';

    try {
      const res = await fetch(`${apiBase}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': supabaseAnonKey,
          'Authorization': `Bearer ${supabaseAnonKey}`
        },
        body: JSON.stringify({ businessId, sessionId, message: text })
      });
      const data = await res.json();
      typingIndicator.style.display = 'none';
      addMessage(data.reply, 'assistant', data.booking);
    } catch (e) {
      typingIndicator.style.display = 'none';
      addMessage("I'm sorry, I'm having trouble connecting. Please try again or call the clinic.", 'assistant');
    }
  }

  sendBtn.onclick = sendMessage;
  userInput.onkeypress = (e) => e.key === 'Enter' && sendMessage();

  // Voice Logic (Vapi)
  async function toggleVoice() {
    if (!vapiAssistantId) return;

    if (isCalling) {
      if (vapi) vapi.stop();
      return;
    }

    if (!vapi) {
      // Lazy load Vapi
      await new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = 'https://unpkg.com/@vapi-ai/web@latest/dist/vapi-web-sdk.js';
        s.onload = resolve;
        document.head.appendChild(s);
      });
      vapi = new Vapi(script.getAttribute('data-vapi-public-key') || '7e4e383b-4c0b-4eb0-8e82-b4094f1c7839'); 
    }

    vapi.on('call-start', () => {
      isCalling = true;
      micBtn.classList.add('active');
      addMessage('Call started. Listening...', 'assistant');
    });

    vapi.on('call-end', () => {
      isCalling = false;
      micBtn.classList.remove('active');
      addMessage('Call ended. Your booking is being processed.', 'assistant');
    });

    vapi.on('message', (msg) => {
      if (msg.type === 'transcript' && msg.transcriptType === 'final') {
        addMessage(msg.transcript, msg.role === 'assistant' ? 'assistant' : 'user');
      }
    });

    vapi.start(vapiAssistantId);
  }

  micBtn.onclick = toggleVoice;

})();
