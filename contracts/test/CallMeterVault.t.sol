// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {CallMeterVault, ICallToken} from "../src/CallMeterVault.sol";

interface Vm {
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function prank(address sender) external;
    function warp(uint256 next) external;
    function expectRevert() external;
}
contract ExactToken is ICallToken {
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function approve(address who, uint256 amount) external { allowance[msg.sender][who] = amount; }
    function transferFrom(address from,address to,uint256 amount) external returns(bool){
        allowance[from][msg.sender] -= amount; balanceOf[from]-=amount;balanceOf[to]+=amount;return true;
    }
    function transfer(address to,uint256 amount) external returns(bool){
        balanceOf[msg.sender]-=amount;balanceOf[to]+=amount;return true;
    }
}
contract CallMeterVaultTest {
    Vm internal constant vm=Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal constant SIGNER=2345;
    address internal constant RESERVE=address(12);
    address internal constant OWNER=address(13);
    address internal constant TREASURY=address(14);
    ExactToken internal token;
    CallMeterVault internal vault;
    bytes32 internal id;
    function setUp() public {
        vm.warp(1000);token=new ExactToken();vault=new CallMeterVault(token,TREASURY);
        token.mint(address(this),200);token.approve(address(vault),200);
        id=_open(1);
    }
    function _open(uint256 nonce) internal returns (bytes32) {
        CallMeterVault.Terms memory terms=CallMeterVault.Terms(bytes32(uint256(99)),vm.addr(SIGNER),OWNER,RESERVE,OWNER,1,100,100);
        return vault.startCall(bytes32(nonce),terms);
    }
    function _tick(uint64 sec) internal{
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(SIGNER,vault.voucherDigest(id,sec));
        vault.settleTick(id,sec,v,r,s);
    }
    function testSplitAndRefund() public {
        vm.warp(1019);_tick(9);_tick(10);_tick(19);
        vm.prank(OWNER);vault.endCall(id,19,0,0,0);
        require(vault.claimable(RESERVE)==9 && vault.claimable(OWNER)==5 && vault.claimable(TREASURY)==5);
        require(vault.claimable(address(this))==81);
        vault.withdrawFor(address(this));vault.withdrawFor(RESERVE);vault.withdrawFor(OWNER);vault.withdrawFor(TREASURY);
        require(token.balanceOf(address(vault))==0);
        vm.expectRevert();vault.refundExpired(id);
    }
    function testReplayAndCaps() public {
        vm.warp(1005);
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(SIGNER,vault.voucherDigest(id,5));
        vault.settleTick(id,5,v,r,s);
        vm.expectRevert();vault.settleTick(id,5,v,r,s);
        bytes32 other=_open(2);vm.warp(1010);
        vm.expectRevert();vault.settleTick(other,5,v,r,s);
        (v,r,s)=vm.sign(SIGNER,vault.voucherDigest(id,101));
        vm.warp(1101);vm.expectRevert();vault.settleTick(id,101,v,r,s);
    }
    function testStopWindow() public{
        vm.warp(1011);vault.requestClose(id);vm.warp(1015);_tick(11);
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(SIGNER,vault.voucherDigest(id,12));
        vm.expectRevert();vault.settleTick(id,12,v,r,s);
        vm.expectRevert();vault.refundExpired(id);vm.warp(1132);vault.refundExpired(id);
        require(vault.claimable(address(this))==89);
    }
}
