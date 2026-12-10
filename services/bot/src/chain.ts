/** What the bot needs to know about a match from the chain. */
export interface ChainMatch { player: bigint; status: number; turn: number; formHome: number; formAway: number }
export interface ChainReader { getMatch(matchId: bigint): Promise<ChainMatch | null> }

/**
 * Reads ZapGame.get_match over RPC. GameMatch serializes as:
 * [player, opponent, status, stage, deadline, turn, possession, phase, zone, form_home, form_away, ...rest of Core]
 * UNVERIFIED against a deployed contract: check the indexes after the first Sepolia deploy.
 */
export class RpcChainReader implements ChainReader {
  constructor(private rpcUrl: string, private game: string) {}
  async getMatch(matchId: bigint): Promise<ChainMatch | null> {
    const { RpcProvider } = await import('starknet');
    const out = await new RpcProvider({ nodeUrl: this.rpcUrl }).callContract({ contractAddress: this.game, entrypoint: 'get_match', calldata: [matchId.toString()] });
    const f = out.map((x) => BigInt(x));
    if (f.length < 11 || f[0] === 0n) return null; // unknown ids read back as an all-zero struct
    return { player: f[0], status: Number(f[2]), turn: Number(f[5]), formHome: Number(f[9]), formAway: Number(f[10]) };
  }
}

/** Dev only: trusts what the client says. Never run the bot like this in front of real players. */
export class NoChain implements ChainReader {
  async getMatch(): Promise<ChainMatch | null> { return null; }
}
