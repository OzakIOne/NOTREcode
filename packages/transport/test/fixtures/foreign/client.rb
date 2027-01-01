# A standard-library HTTP caller for the same scratch server and report as client.py.
require 'digest/sha2'
require 'json'
require 'net/http'

# Strip schema annotations, preserving field names and literal values. The wire
# order matters because the fingerprint uses compact JSON in that order.
def without_help(value)
  return value.map { |item| without_help(item) } if value.is_a?(Array)
  return value unless value.is_a?(Hash)

  kept = {}
  value.each do |key, item|
    case key
    when 'title', 'description', 'examples'
      next
    when 'enum', 'const', 'default', 'required'
      kept[key] = item
    when 'properties', 'patternProperties', '$defs'
      kept[key] = item.transform_values { |schema| without_help(schema) }
    else
      kept[key] = without_help(item)
    end
  end
  if kept.key?('allOf')
    members = kept.delete('allOf').reject { |item| item == {} }
    return members.first if members.length == 1 && kept.empty?

    kept['allOf'] = members unless members.empty?
  end
  kept
end

def fingerprint(contract)
  parts = { id: contract.fetch('id'), kind: contract.fetch('kind') }
  %w[input output error].each do |key|
    parts[key] = without_help(contract[key]) if contract.key?(key)
  end
  parts[:repeats] = contract['repeats'] if contract.key?('repeats')
  Digest::SHA256.hexdigest(JSON.generate(parts))[0, 16]
end

class Drift < StandardError; end

class Caller
  def initialize(address, token)
    uri = URI(address)
    @http = Net::HTTP.new(uri.host, uri.port, nil)
    @http.open_timeout = @http.read_timeout = 30
    @token = token
    document = post('operations.contracts', { ids: %w[threads.list threads.create] })
    raise 'unsupported manifest' unless document['manifestVersion'] == 1 && document['encoding'] == 'effect-canonical-json'

    @contracts = document.fetch('operations').to_h { |entry| [entry.fetch('id'), entry] }
  end

  attr_reader :contracts

  def call(id, input, expected: nil, authenticated: true)
    served = contracts.fetch(id).fetch('fingerprint')
    if expected && expected != served
      raise Drift, "#{id}: expected #{expected}, received #{served}, the call was not sent"
    end
    post(id, input, authenticated)
  end

  private

  def post(id, input, authenticated = true)
    headers = { 'Content-Type' => 'application/json' }
    headers['Authorization'] = "Bearer #{@token}" if authenticated
    response = @http.post("/invoke/#{id}", JSON.generate(input), headers)
    body = JSON.parse(response.body)
    return { refused: true, status: response.code.to_i, error: body } unless response.is_a?(Net::HTTPSuccess)

    body
  end
end

client = Caller.new(ARGV.fetch(0), ENV.fetch('NOTRECODE_FOREIGN_TOKEN'))
stale = ARGV.fetch(1)
contracts = client.contracts.transform_values do |entry|
  derived = fingerprint(entry)
  served = entry.fetch('fingerprint')
  raise 'contract fingerprint mismatch' unless derived == served

  { served: served, derived: derived, agrees: true, kind: entry.fetch('kind') }
end
properties = client.contracts.fetch('threads.list').fetch('input').fetch('properties').keys.sort
read = client.call('threads.list', {})
refused = client.call('threads.create', { title: 'no token' }, authenticated: false)
begin
  client.call('threads.create', { title: 'drifted' }, expected: stale)
  raise 'sent a drifted write'
rescue Drift => error
  drift = { refused: true, expected: stale, served: contracts.fetch('threads.create')[:served], message: error.message }
end
after = client.call('threads.list', {})
puts JSON.generate(contracts: contracts, described: { id: 'threads.list', properties: properties },
                   read: { threads: read.fetch('threads').length, next: read.fetch('next') },
                   refused: refused, drift: drift, after: { threads: after.fetch('threads').length })
