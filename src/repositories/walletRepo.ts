import walletModel from '../entities/wallet';
import { logger } from '../observability/logger';

export default class WalletRepository {
  /**
   * Adds a ledger entry and updates the balance in one atomic update.
   * Idempotent per (wallet, paymentId): replaying the same payment is a no-op, so a
   * retried confirmation can safely re-run every ledger write.
   */
  /** The name a user's wallet entries carry, for entries written without a fresh lookup. */
  nameOf = async (userId: string): Promise<string | undefined> => {
    const wallet = await walletModel.findOne({ userId }, { 'transactions.userName': 1 }).lean();
    return wallet?.transactions?.[0]?.userName;
  };

  addTransaction = async (
    userId: string,
    userName: string,
    type: 'credit' | 'debit',
    amount: number,
    description: string,
    rideId: string,
    paymentId: string,
  ): Promise<'recorded' | 'already_recorded'> => {
    const now = new Date();
    const payoutDate = new Date(now);
    payoutDate.setDate(now.getDate() + 10); // payout 10 days after the booking

    const transaction = {
      description,
      type,
      amount,
      date: now,
      payoutDate,
      userId,
      userName,
      rideId,
      paymentId,
    };

    try {
      const updated = await walletModel.findOneAndUpdate(
        { userId, 'transactions.paymentId': { $ne: paymentId } },
        {
          $inc: { balance: type === 'credit' ? amount : -amount },
          $push: { transactions: transaction },
        },
        { new: true, upsert: true }, // creates the wallet on first use
      );
      return updated ? 'recorded' : 'already_recorded';
    } catch (error) {
      // The wallet exists and already has this payment, so the filter didn't match and
      // the upsert collided with the unique userId: the entry is already there.
      if ((error as { code?: number }).code === 11000) return 'already_recorded';
      logger.error('Error adding transaction:', (error as Error).message);
      throw new Error('Error adding transaction to wallet.', { cause: error });
    }
  };
}
