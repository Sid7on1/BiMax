exports.matches = (items, query) => {
  const term = query.trim().toLowerCase();
  return term ? items.filter(item => item.toLowerCase().includes(term)) : [];
};
