const path = require('node:path');
module.exports = {
  content: [path.join(__dirname, 'index.html'), path.join(__dirname, 'src/**/*.{js,jsx}')],
  theme: { extend: { fontFamily: { tile: ['"Arial Rounded MT Bold"', '"Segoe UI"', 'system-ui', 'sans-serif'] } } },
  plugins: [],
};
