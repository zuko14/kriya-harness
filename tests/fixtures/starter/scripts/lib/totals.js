exports.totals = (rows) => {
  const byCity = {}
  for (const [city, amount] of rows) byCity[city] = (byCity[city] || 0) + Number(amount)
  return byCity
}
