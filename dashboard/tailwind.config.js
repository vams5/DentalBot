/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{html,ts}",
  ],
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: '#00d2ff',
          dark: '#3a7bd5',
        }
      }
    },
  },
  plugins: [],
}
