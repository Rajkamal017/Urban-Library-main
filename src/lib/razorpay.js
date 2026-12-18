let razorpayScriptPromise = null;

export function loadRazorpayCheckout() {
  if (typeof window !== 'undefined' && typeof window.Razorpay === 'function') {
    return Promise.resolve(window.Razorpay);
  }
  if (!razorpayScriptPromise) {
    razorpayScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => {
        if (typeof window.Razorpay === 'function') {
          resolve(window.Razorpay);
        } else {
          razorpayScriptPromise = null;
          reject(new Error('Razorpay checkout failed to initialize.'));
        }
      };
      script.onerror = () => {
        razorpayScriptPromise = null;
        reject(new Error('Could not load Razorpay checkout. Check your internet connection.'));
      };
      document.body.appendChild(script);
    });
  }
  return razorpayScriptPromise;
}

export async function openRazorpayCheckout({
  key,
  orderId,
  amountPaise,
  title = 'The Urban Library · Dhanbad',
  description,
  prefill = {},
}) {
  const RazorpayCtor = await loadRazorpayCheckout();
  return new Promise((resolve, reject) => {
    let settled = false;
    const rzp = new RazorpayCtor({
      key,
      amount: amountPaise,
      currency: 'INR',
      name: title,
      description,
      order_id: orderId,
      prefill,
      theme: { color: '#1D6FD1' },
      handler: (response) => {
        settled = true;
        resolve(response);
      },
      modal: {
        ondismiss: () => {
          if (!settled) {
            reject(new Error('Payment cancelled before completion.'));
          }
        },
      },
    });
    rzp.on('payment.failed', (resp) => {
      if (!settled) {
        settled = true;
        reject(new Error(resp?.error?.description || 'Razorpay payment failed.'));
      }
    });
    rzp.open();
  });
}
