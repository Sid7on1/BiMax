const { matches } = require('./search.cjs');

exports.results = (items, state) => matches(items, state.query);
exports.close = state => ({ ...state, open: false });
